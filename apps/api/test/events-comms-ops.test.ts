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

describe('Events, Communication, Operations & Analytics Integration', () => {
  let app: INestApplication;
  let baseUrl: string;

  before(async () => {
    loadRootEnv();
    app = await NestFactory.create(AppModule, { logger: false });
    app.use(cookieParser());
    app.use(express.urlencoded({ extended: true }));
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address();
    const port = typeof addr === 'object' && addr ? addr.port : 4200;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await app.close();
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

  it('serves public event catalog without authentication', async () => {
    const sessRes = await fetch(`${baseUrl}/api/v1/public/sessions`);
    assert.equal(sessRes.status, 200);
    const { sessions } = (await sessRes.json()) as { sessions: unknown[] };
    assert.equal(sessions.length, 12);

    const venueRes = await fetch(`${baseUrl}/api/v1/public/venue`);
    assert.equal(venueRes.status, 200);
  });

  it('enforces event eligibility, scoped announcements, issue reporting, and staff overview', async () => {
    const volProd = await loginAs('vol.prod@demo.slush.internal');
    const volMktg = await loginAs('vol.mktg@demo.slush.internal');
    const vleadInfo = await loginAs('vlead.info@demo.slush.internal');
    const staff = await loginAs('staff@demo.slush.internal');

    // Production volunteer sees Production training event; Marketing volunteer does not
    const prodEventsRes = await fetch(`${baseUrl}/api/v1/events`, {
      headers: { authorization: `Bearer ${volProd.accessToken}` },
    });
    assert.equal(prodEventsRes.status, 200);
    const { events: prodEvents } = (await prodEventsRes.json()) as {
      events: { id: string; title: string }[];
    };
    const prodTraining = prodEvents.find((e) => e.title.includes('Production Team'));
    assert.ok(prodTraining);

    const mktgEventsRes = await fetch(`${baseUrl}/api/v1/events`, {
      headers: { authorization: `Bearer ${volMktg.accessToken}` },
    });
    const { events: mktgEvents } = (await mktgEventsRes.json()) as {
      events: { title: string }[];
    };
    assert.equal(mktgEvents.some((e) => e.title.includes('Production Team')), false);

    // Marketing volunteer cannot register for Production training (403)
    const crossReg = await fetch(`${baseUrl}/api/v1/events/${prodTraining.id}/register`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${volMktg.accessToken}`,
        'idempotency-key': `evcross-${crypto.randomUUID()}`,
      },
    });
    assert.equal(crossReg.status, 403);

    // Staff publishes GLOBAL announcement & vol.prod acknowledges
    const annRes = await fetch(`${baseUrl}/api/v1/announcements`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${staff.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `ann-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        channelType: 'GLOBAL',
        priority: 'HIGH',
        requiresAcknowledgement: true,
        title: 'Day 7 Integration Notice',
        body: 'All teams check in 15m early.',
      }),
    });
    assert.equal(annRes.status, 201);
    const { announcementId } = (await annRes.json()) as { announcementId: string };

    const ackRes = await fetch(`${baseUrl}/api/v1/announcements/${announcementId}/acknowledge`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${volProd.accessToken}`,
        'idempotency-key': `ack-${crypto.randomUUID()}`,
      },
    });
    assert.equal(ackRes.status, 201);

    // Volunteer Lead reports an operational issue and Staff resolves it
    const issueRes = await fetch(`${baseUrl}/api/v1/operations/issues`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${vleadInfo.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `iss-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        severity: 'MEDIUM',
        title: 'Scanner battery low',
        description: 'Need spare USB-C battery pack at Info Point 2.',
      }),
    });
    assert.equal(issueRes.status, 201);
    const { issueId } = (await issueRes.json()) as { issueId: string };

    const resolveRes = await fetch(`${baseUrl}/api/v1/operations/issues/${issueId}`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${staff.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `res-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ status: 'RESOLVED' }),
    });
    assert.equal(resolveRes.status, 200);

    // Staff Operations Overview returns live aggregations
    const overviewRes = await fetch(`${baseUrl}/api/v1/operations/overview`, {
      headers: { authorization: `Bearer ${staff.accessToken}` },
    });
    assert.equal(overviewRes.status, 200);
    const overview = (await overviewRes.json()) as {
      shifts: { total_capacity: number; total_booked: number; coveragePercent: number };
      understaffedShifts: unknown[];
    };
    assert.ok(overview.shifts.total_capacity > 0);
    assert.ok(overview.understaffedShifts.length > 0);
  });
});
