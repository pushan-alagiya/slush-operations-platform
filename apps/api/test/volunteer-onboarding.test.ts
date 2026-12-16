import 'reflect-metadata';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import express from 'express';
import { DatabaseService } from '../src/common/database/database.module';
import { AppModule } from '../src/main';

function loadRootEnv(): void {
  if (process.env.DATABASE_URL) return;
  const envPath = path.resolve(process.cwd(), '../../.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

describe('Organisation, Volunteer Lifecycle & Onboarding Gate Integration', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let baseUrl: string;
  let testApplicantId: string;
  const testApplicantEmail = `applicant.${crypto.randomBytes(4).toString('hex')}@demo.slush.internal`;

  before(async () => {
    loadRootEnv();
    app = await NestFactory.create(AppModule, { logger: false });
    app.use(cookieParser());
    app.use(express.urlencoded({ extended: true }));
    await app.listen(0, '127.0.0.1');
    db = app.get(DatabaseService);
    const addr = app.getHttpServer().address();
    const port = typeof addr === 'object' && addr ? addr.port : 4200;
    baseUrl = `http://127.0.0.1:${port}`;

    // Create a fresh applicant user for end-to-end lifecycle verification
    const hash = bcrypt.hashSync('SlushDemo2027!', 10);
    const userRes = await db.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, status) VALUES ($1, $2, 'ACTIVE') RETURNING id`,
      [testApplicantEmail, hash]
    );
    testApplicantId = userRes.rows[0].id;
    await db.query(
      `INSERT INTO user_profiles (user_id, full_name, country) VALUES ($1, 'Test Applicant', 'Finland')`,
      [testApplicantId]
    );
  });

  after(async () => {
    try {
      if (db && testApplicantId) {
        await db.query('DELETE FROM volunteer_application_history WHERE actor_user_id = $1', [testApplicantId]);
        await db.query('DELETE FROM users WHERE id = $1', [testApplicantId]);
      }
    } finally {
      await app.close();
    }
  });

  async function loginAs(email: string) {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'SlushDemo2027!' }),
    });
    assert.equal(res.status, 201);
    return (await res.json()) as { accessToken: string };
  }

  it('lists 10 seeded teams and 25 operational areas', async () => {
    const { accessToken } = await loginAs('lead.prod@demo.slush.internal');
    const teamsRes = await fetch(`${baseUrl}/api/v1/teams`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(teamsRes.status, 200);
    const teamsBody = (await teamsRes.json()) as { teams: { id: string; slug: string }[] };
    assert.equal(teamsBody.teams.length, 10);

    const areasRes = await fetch(`${baseUrl}/api/v1/teams/areas`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(areasRes.status, 200);
    const areasBody = (await areasRes.json()) as { operationalAreas: unknown[] };
    assert.equal(areasBody.operationalAreas.length, 25);
  });

  it('executes full Volunteer Application -> Team Lead Acceptance -> Onboarding Gate -> ONBOARDED flow', async () => {
    const applicantAuth = await loginAs(testApplicantEmail);
    const leadProdAuth = await loginAs('lead.prod@demo.slush.internal');

    // Lookup Production & Marketing team IDs
    const teamsRes = await fetch(`${baseUrl}/api/v1/teams`, {
      headers: { authorization: `Bearer ${leadProdAuth.accessToken}` },
    });
    const { teams } = (await teamsRes.json()) as { teams: { id: string; slug: string }[] };
    const prodTeam = teams.find((t) => t.slug === 'production')!;
    const mktgTeam = teams.find((t) => t.slug === 'marketing')!;

    // 1. Save DRAFT, then SUBMIT application
    const draftRes = await fetch(`${baseUrl}/api/v1/volunteers/applications`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${applicantAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `draft-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        preferredTeamIds: [prodTeam.id],
        preferredRoles: ['Information Desk'],
        skills: ['Finnish', 'English'],
        consentGranted: false,
        action: 'SAVE_DRAFT',
      }),
    });
    assert.equal(draftRes.status, 201);
    const draftBody = (await draftRes.json()) as { applicationId: string; status: string };
    assert.equal(draftBody.status, 'DRAFT');

    const submitRes = await fetch(`${baseUrl}/api/v1/volunteers/applications`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${applicantAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `submit-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        preferredTeamIds: [prodTeam.id],
        preferredRoles: ['Information Desk'],
        skills: ['Finnish', 'English'],
        consentGranted: true,
        action: 'SUBMIT',
      }),
    });
    assert.equal(submitRes.status, 201);
    const submitBody = (await submitRes.json()) as { applicationId: string; status: string };
    assert.equal(submitBody.status, 'SUBMITTED');

    // 2. Production Team Lead cannot accept into Marketing team (403)
    const crossAccept = await fetch(
      `${baseUrl}/api/v1/volunteers/applications/${submitBody.applicationId}/status`,
      {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${leadProdAuth.accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': `cross-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({ status: 'ACCEPTED', assignedTeamId: mktgTeam.id }),
      }
    );
    assert.equal(crossAccept.status, 403);

    // 3. Production Team Lead moves SUBMITTED -> UNDER_REVIEW -> ACCEPTED
    const reviewRes = await fetch(
      `${baseUrl}/api/v1/volunteers/applications/${submitBody.applicationId}/status`,
      {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${leadProdAuth.accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': `rev-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({ status: 'UNDER_REVIEW', reason: 'Strong language skills' }),
      }
    );
    assert.equal(reviewRes.status, 200);

    const acceptRes = await fetch(
      `${baseUrl}/api/v1/volunteers/applications/${submitBody.applicationId}/status`,
      {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${leadProdAuth.accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': `acc-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({ status: 'ACCEPTED', assignedTeamId: prodTeam.id }),
      }
    );
    assert.equal(acceptRes.status, 200);

    // 4. Before onboarding completion, shift-booking gate returns eligible: false
    const preEligRes = await fetch(
      `${baseUrl}/api/v1/volunteers/me/eligibility?teamId=${prodTeam.id}`,
      { headers: { authorization: `Bearer ${applicantAuth.accessToken}` } }
    );
    assert.equal(preEligRes.status, 200);
    const preElig = (await preEligRes.json()) as { eligible: boolean; incompleteTasks: unknown[] };
    assert.equal(preElig.eligible, false);
    assert.equal(preElig.incompleteTasks.length, 4);

    // 5. Fetch onboarding tasks; verify document-ack task requires version ID
    const onbRes = await fetch(`${baseUrl}/api/v1/volunteers/me/onboarding`, {
      headers: { authorization: `Bearer ${applicantAuth.accessToken}` },
    });
    assert.equal(onbRes.status, 200);
    const onbBody = (await onbRes.json()) as {
      completionPercent: number;
      tasks: {
        id: string;
        document_id: string | null;
        current_version_id: string | null;
      }[];
    };
    assert.equal(onbBody.completionPercent, 0);
    assert.equal(onbBody.tasks.length, 4);

    const docTask = onbBody.tasks.find((t) => t.document_id !== null)!;
    const missingVerRes = await fetch(
      `${baseUrl}/api/v1/volunteers/me/onboarding/tasks/${docTask.id}/complete`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${applicantAuth.accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': `nover-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(missingVerRes.status, 400);

    // 6. Complete all 4 required tasks with document version ack -> auto-promotes to ONBOARDED
    let promoted = false;
    for (const task of onbBody.tasks) {
      const compRes = await fetch(
        `${baseUrl}/api/v1/volunteers/me/onboarding/tasks/${task.id}/complete`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${applicantAuth.accessToken}`,
            'content-type': 'application/json',
            'idempotency-key': `comp-${task.id}-${crypto.randomUUID()}`,
          },
          body: JSON.stringify(
            task.current_version_id
              ? { acknowledgedDocumentVersionId: task.current_version_id }
              : {}
          ),
        }
      );
      assert.equal(compRes.status, 201);
      const compBody = (await compRes.json()) as { promotedToOnboarded: boolean };
      if (compBody.promotedToOnboarded) promoted = true;
    }
    assert.equal(promoted, true);

    // 7. Shift-booking gate now returns eligible: true
    const postEligRes = await fetch(
      `${baseUrl}/api/v1/volunteers/me/eligibility?teamId=${prodTeam.id}`,
      { headers: { authorization: `Bearer ${applicantAuth.accessToken}` } }
    );
    assert.equal(postEligRes.status, 200);
    const postElig = (await postEligRes.json()) as { eligible: boolean };
    assert.equal(postElig.eligible, true);
  });
});
