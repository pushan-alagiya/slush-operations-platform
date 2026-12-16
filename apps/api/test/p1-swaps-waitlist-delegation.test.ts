import 'reflect-metadata';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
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

describe('P1 Shift Waitlists, Shift Swaps, Delegations, .ics & Catering CSV', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let baseUrl: string;
  const createdShiftIds: string[] = [];
  const createdDelegationIds: string[] = [];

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
  });

  after(async () => {
    try {
      if (db) {
        if (createdShiftIds.length > 0) {
          await db.query('DELETE FROM shifts WHERE id = ANY($1::uuid[])', [createdShiftIds]);
        }
        if (createdDelegationIds.length > 0) {
          await db.query('DELETE FROM delegated_access_grants WHERE id = ANY($1::uuid[])', [
            createdDelegationIds,
          ]);
        }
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
    return (await res.json()) as { accessToken: string; user: { id: string } };
  }

  it('auto-promotes FIFO waitlist on shift cancellation and approves shift swaps', async () => {
    const leadAuth = await loginAs('lead.prod@demo.slush.internal');
    const teamsRes = await fetch(`${baseUrl}/api/v1/teams`, {
      headers: { authorization: `Bearer ${leadAuth.accessToken}` },
    });
    const { teams } = (await teamsRes.json()) as { teams: { id: string; slug: string }[] };
    const prodTeam = teams.find((t) => t.slug === 'production')!;

    const areasRes = await fetch(`${baseUrl}/api/v1/teams/${prodTeam.id}/areas`, {
      headers: { authorization: `Bearer ${leadAuth.accessToken}` },
    });
    const { operationalAreas } = (await areasRes.json()) as { operationalAreas: { id: string }[] };
    const areaId = operationalAreas[0].id;

    // Create capacity=1 shift on 2027-11-20 (far enough in future for self-cancel)
    const createRes = await fetch(`${baseUrl}/api/v1/shifts`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${leadAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `p1s-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        operationalAreaId: areaId,
        title: 'P1 Waitlist & Swap Shift',
        locationDetail: 'Info Point 2',
        startsAt: '2027-11-21T15:00:00+02:00',
        endsAt: '2027-11-21T18:00:00+02:00',
        capacity: 1,
        requiresOnboarding: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const { shiftId } = (await createRes.json()) as { shiftId: string };
    createdShiftIds.push(shiftId);

    const volsRes = await db.query<{ email: string }>(
      `SELECT u.email FROM volunteer_applications va JOIN users u ON u.id = va.user_id
       WHERE va.assigned_team_id = $1 AND va.status = 'ONBOARDED' ORDER BY u.email ASC LIMIT 3`,
      [prodTeam.id]
    );
    const [v1, v2, v3] = await Promise.all(volsRes.rows.map((r) => loginAs(r.email)));

    // v1 books (shift becomes FULL)
    const b1 = await fetch(`${baseUrl}/api/v1/shifts/${shiftId}/book`, {
      method: 'POST',
      headers: { authorization: `Bearer ${v1.accessToken}`, 'idempotency-key': `b1-${crypto.randomUUID()}` },
    });
    assert.equal(b1.status, 201);

    // v2 joins waitlist
    const w2 = await fetch(`${baseUrl}/api/v1/shifts/${shiftId}/waitlist`, {
      method: 'POST',
      headers: { authorization: `Bearer ${v2.accessToken}`, 'idempotency-key': `w2-${crypto.randomUUID()}` },
    });
    assert.equal(w2.status, 201);

    // v1 cancels -> v2 is automatically promoted
    const c1 = await fetch(`${baseUrl}/api/v1/shifts/${shiftId}/cancel`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${v1.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `c1-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ reason: 'Testing FIFO promotion' }),
    });
    assert.equal(c1.status, 201);
    const cancelBody = (await c1.json()) as { promotedUserId: string };
    assert.equal(cancelBody.promotedUserId, v2.user.id);

    // v2 requests shift swap to v3, Lead approves
    const v2Shifts = await (
      await fetch(`${baseUrl}/api/v1/volunteers/me/shifts`, {
        headers: { authorization: `Bearer ${v2.accessToken}` },
      })
    ).json() as { assignments: { assignment_id: string; shift_id: string }[] };
    const v2Assign = v2Shifts.assignments.find((a) => a.shift_id === shiftId)!;

    const swapReq = await fetch(`${baseUrl}/api/v1/shift-swaps`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${v2.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `sw-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ assignmentId: v2Assign.assignment_id, targetUserId: v3.user.id, reason: 'Conflict' }),
    });
    assert.equal(swapReq.status, 201);
    const { swapId } = (await swapReq.json()) as { swapId: string };

    const swapApprove = await fetch(`${baseUrl}/api/v1/shift-swaps/${swapId}`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${leadAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `swa-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    assert.equal(swapApprove.status, 200);
    const swapOut = (await swapApprove.json()) as { status: string; reassignedTo: string };
    assert.equal(swapOut.status, 'APPROVED');
    assert.equal(swapOut.reassignedTo, v3.user.id);

    // .ics calendar feed for v3 includes the reassigned shift
    const icsRes = await fetch(`${baseUrl}/api/v1/volunteers/me/calendar.ics`, {
      headers: { authorization: `Bearer ${v3.accessToken}` },
    });
    assert.equal(icsRes.status, 200);
    const icsText = await icsRes.text();
    assert.ok(icsText.includes('BEGIN:VCALENDAR'));
    assert.ok(icsText.includes('P1 Waitlist & Swap Shift'));
  });

  it('grants & revokes temporary delegated access and exports catering CSV', async () => {
    const staffAuth = await loginAs('staff@demo.slush.internal');
    const leadAuth = await loginAs('lead.prod@demo.slush.internal');
    const volAuth = await loginAs('vol.prod@demo.slush.internal');

    const teamsRes = await fetch(`${baseUrl}/api/v1/teams`, {
      headers: { authorization: `Bearer ${leadAuth.accessToken}` },
    });
    const { teams } = (await teamsRes.json()) as { teams: { id: string; slug: string }[] };
    const prodTeam = teams.find((t) => t.slug === 'production')!;

    // Grant vol.prod temporary TEAM_LEAD delegation on Production
    const delRes = await fetch(`${baseUrl}/api/v1/delegations`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${leadAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `del-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        granteeUserId: volAuth.user.id,
        roleCode: 'TEAM_LEAD',
        teamId: prodTeam.id,
        reason: 'Lead lunch break cover',
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3600_000).toISOString(),
      }),
    });
    assert.equal(delRes.status, 201);
    const { delegationId } = (await delRes.json()) as { delegationId: string };
    createdDelegationIds.push(delegationId);

    // Now vol.prod can read Production team roster via delegated access
    const rosterRes = await fetch(`${baseUrl}/api/v1/teams/${prodTeam.id}/volunteers`, {
      headers: { authorization: `Bearer ${volAuth.accessToken}` },
    });
    assert.equal(rosterRes.status, 200);

    // Revoke delegation -> vol.prod loses roster access (403)
    const revRes = await fetch(`${baseUrl}/api/v1/delegations/${delegationId}`, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${leadAuth.accessToken}`,
        'idempotency-key': `delrev-${crypto.randomUUID()}`,
      },
    });
    assert.equal(revRes.status, 200);

    const postRevRoster = await fetch(`${baseUrl}/api/v1/teams/${prodTeam.id}/volunteers`, {
      headers: { authorization: `Bearer ${volAuth.accessToken}` },
    });
    assert.equal(postRevRoster.status, 403);

    // Staff Catering CSV export
    const csvRes = await fetch(`${baseUrl}/api/v1/meals/catering-export`, {
      headers: { authorization: `Bearer ${staffAuth.accessToken}` },
    });
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.headers.get('content-type')?.includes('text/csv'));
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('service_date,meal_type,location'));
    assert.ok(csvText.includes('diet_category,reserved_volunteers'));
  });
});
