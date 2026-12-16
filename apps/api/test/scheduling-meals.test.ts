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

describe('Scheduling Concurrency, QR Check-In & Shift-Aware Meal Coverage Integration', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let baseUrl: string;
  const createdShiftIds: string[] = [];
  const createdAreaIds: string[] = [];
  const createdMealPeriodIds: string[] = [];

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
        if (createdAreaIds.length > 0) {
          await db.query('DELETE FROM operational_areas WHERE id = ANY($1::uuid[])', [createdAreaIds]);
        }
        if (createdMealPeriodIds.length > 0) {
          await db.query('DELETE FROM meal_periods WHERE id = ANY($1::uuid[])', [createdMealPeriodIds]);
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
    return (await res.json()) as { accessToken: string };
  }

  it('prevents overbooking under 8 simultaneous shift booking requests (capacity = 2)', async () => {
    const leadAuth = await loginAs('lead.prod@demo.slush.internal');

    // Get Production team & first operational area
    const teamsRes = await fetch(`${baseUrl}/api/v1/teams`, {
      headers: { authorization: `Bearer ${leadAuth.accessToken}` },
    });
    const { teams } = (await teamsRes.json()) as { teams: { id: string; slug: string }[] };
    const prodTeam = teams.find((t) => t.slug === 'production')!;

    const areasRes = await fetch(`${baseUrl}/api/v1/teams/${prodTeam.id}/areas`, {
      headers: { authorization: `Bearer ${leadAuth.accessToken}` },
    });
    const { operationalAreas } = (await areasRes.json()) as {
      operationalAreas: { id: string }[];
    };
    const areaId = operationalAreas[0].id;

    // Create a capacity=2 shift on a clean future date (2027-11-20) so no seeded overlaps interfere
    const createRes = await fetch(`${baseUrl}/api/v1/shifts`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${leadAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `shift-race-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        operationalAreaId: areaId,
        title: 'Concurrency Test Shift',
        locationDetail: 'Test Desk',
        startsAt: '2027-11-20T09:00:00+02:00',
        endsAt: '2027-11-20T12:00:00+02:00',
        capacity: 2,
        requiresOnboarding: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const { shiftId } = (await createRes.json()) as { shiftId: string };
    createdShiftIds.push(shiftId);

    // Fetch 8 onboarded Production volunteers
    const volsRes = await db.query<{ email: string }>(
      `SELECT u.email
       FROM volunteer_applications va
       JOIN users u ON u.id = va.user_id
       WHERE va.assigned_team_id = $1 AND va.status = 'ONBOARDED'
       LIMIT 8`,
      [prodTeam.id]
    );
    assert.equal(volsRes.rows.length, 8);

    const tokens = await Promise.all(volsRes.rows.map((r) => loginAs(r.email)));
    const results = await Promise.all(
      tokens.map((t, idx) =>
        fetch(`${baseUrl}/api/v1/shifts/${shiftId}/book`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${t.accessToken}`,
            'idempotency-key': `race-${idx}-${crypto.randomUUID()}`,
          },
        })
      )
    );

    const statuses = results.map((r) => r.status);
    const successes = statuses.filter((s) => s === 201).length;
    const conflicts = statuses.filter((s) => s === 409).length;
    assert.equal(successes, 2);
    assert.equal(conflicts, 6);

    const dbCount = await db.query<{ booked_count: number; status: string }>(
      'SELECT booked_count, status FROM shifts WHERE id = $1',
      [shiftId]
    );
    assert.equal(dbCount.rows[0].booked_count, 2);
    assert.equal(dbCount.rows[0].status, 'FULL');
  });

  it('enforces shift rest interval, opaque QR check-in, C_min meal guard, and dietary privacy', async () => {
    const staffAuth = await loginAs('staff@demo.slush.internal');
    const vleadAuth = await loginAs('vlead.info@demo.slush.internal');

    // Setup isolated test area (min_coverage = 2) on 2027-11-20
    const eventRes = await db.query<{ id: string }>(
      `SELECT id FROM events WHERE status = 'ACTIVE' LIMIT 1`
    );
    const eventId = eventRes.rows[0].id;
    const prodRes = await db.query<{ id: string }>(
      `SELECT id FROM teams WHERE slug = 'production' LIMIT 1`
    );
    const prodTeamId = prodRes.rows[0].id;

    const areaIns = await db.query<{ id: string }>(
      `INSERT INTO operational_areas (event_id, team_id, lead_user_id, name, location_name, min_coverage)
       VALUES ($1, $2, (SELECT id FROM users WHERE email = 'vlead.info@demo.slush.internal'), $3, 'Test Zone', 2)
       RETURNING id`,
      [eventId, prodTeamId, `Test Coverage Area ${crypto.randomBytes(3).toString('hex')}`]
    );
    const testAreaId = areaIns.rows[0].id;
    createdAreaIds.push(testAreaId);

    // Grant vlead.info VOLUNTEER_LEAD scope on testAreaId (cascades on area delete)
    await db.query(
      `INSERT INTO user_role_assignments (user_id, role_id, event_id, team_id, operational_area_id)
       VALUES (
         (SELECT id FROM users WHERE email = 'vlead.info@demo.slush.internal'),
         (SELECT id FROM roles WHERE code = 'VOLUNTEER_LEAD'),
         $1, $2, $3
       )`,
      [eventId, prodTeamId, testAreaId]
    );

    // Create Shift 1 (10:00-13:00, cap 5) and Shift 2 (13:15-15:00, cap 5 -> violates 30m rest)
    const s1Res = await fetch(`${baseUrl}/api/v1/shifts`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${staffAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `s1-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        operationalAreaId: testAreaId,
        title: 'Coverage Guard Shift',
        locationDetail: 'Test Zone',
        startsAt: '2027-11-22T10:00:00+02:00',
        endsAt: '2027-11-22T13:00:00+02:00',
        capacity: 5,
        requiresOnboarding: true,
      }),
    });
    assert.equal(s1Res.status, 201);
    const { shiftId: s1Id } = (await s1Res.json()) as { shiftId: string };
    createdShiftIds.push(s1Id);

    const s2Res = await fetch(`${baseUrl}/api/v1/shifts`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${staffAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `s2-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        operationalAreaId: testAreaId,
        title: 'Rest Violation Shift',
        locationDetail: 'Test Zone',
        startsAt: '2027-11-22T13:15:00+02:00',
        endsAt: '2027-11-22T15:00:00+02:00',
        capacity: 5,
        requiresOnboarding: true,
      }),
    });
    assert.equal(s2Res.status, 201);
    const { shiftId: s2Id } = (await s2Res.json()) as { shiftId: string };
    createdShiftIds.push(s2Id);

    // Pick 3 onboarded Production volunteers
    const volsRes = await db.query<{ email: string }>(
      `SELECT u.email
       FROM volunteer_applications va
       JOIN users u ON u.id = va.user_id
       WHERE va.assigned_team_id = $1 AND va.status = 'ONBOARDED'
       ORDER BY u.email ASC
       LIMIT 3`,
      [prodTeamId]
    );
    const [v1, v2, v3] = await Promise.all(volsRes.rows.map((r) => loginAs(r.email)));

    // v1 and v2 book Shift 1 (active = 2 == min_coverage)
    for (const v of [v1, v2]) {
      const bRes = await fetch(`${baseUrl}/api/v1/shifts/${s1Id}/book`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${v.accessToken}`,
          'idempotency-key': `b1-${crypto.randomUUID()}`,
        },
      });
      assert.equal(bRes.status, 201);
    }

    // v1 tries Shift 2 (15 min rest < 30 min) -> 409 SHIFT_OVERLAP_CONFLICT
    const restConflictRes = await fetch(`${baseUrl}/api/v1/shifts/${s2Id}/book`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${v1.accessToken}`,
        'idempotency-key': `rest-${crypto.randomUUID()}`,
      },
    });
    assert.equal(restConflictRes.status, 409);
    const restErr = (await restConflictRes.json()) as { code: string };
    assert.equal(restErr.code, 'SHIFT_OVERLAP_CONFLICT');

    // Opaque QR Check-In: verify zero PII in payload, single-use consumption
    const qrRes = await fetch(`${baseUrl}/api/v1/volunteers/me/checkin-qr`, {
      headers: { authorization: `Bearer ${v1.accessToken}` },
    });
    assert.equal(qrRes.status, 200);
    const { token: qrToken } = (await qrRes.json()) as { token: string };
    const decodedPayload = JSON.parse(
      Buffer.from(qrToken.split('.')[0], 'base64url').toString('utf8')
    ) as Record<string, unknown>;
    assert.deepEqual(Object.keys(decodedPayload).sort(), ['exp', 'jti']);

    const checkInRes = await fetch(`${baseUrl}/api/v1/attendance/checkin`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${vleadAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `qr-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ method: 'QR', token: qrToken }),
    });
    assert.equal(checkInRes.status, 201);
    const checkInBody = (await checkInRes.json()) as { status: string };
    assert.equal(checkInBody.status, 'CHECKED_IN');

    // Reusing the same QR token fails
    const replayQr = await fetch(`${baseUrl}/api/v1/attendance/checkin`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${vleadAuth.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `qr2-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ method: 'QR', token: qrToken }),
    });
    assert.equal(replayQr.status, 409);

    // Create 2 Lunch periods on 2027-11-22: 11:30-12:00 (overlaps Shift 1) and 13:30-14:00 (post-shift)
    const locRes = await db.query<{ id: string }>('SELECT id FROM meal_locations LIMIT 1');
    const locId = locRes.rows[0].id;
    await db.query(
      `INSERT INTO meal_entitlements (event_id, role_code, service_date, max_lunch_per_day, max_dinner_per_day)
       VALUES ($1, 'VOLUNTEER', '2027-11-22', 1, 1)
       ON CONFLICT (event_id, role_code, service_date) DO NOTHING`,
      [eventId]
    );
    const mpOverlapRes = await db.query<{ id: string }>(
      `INSERT INTO meal_periods (event_id, location_id, meal_type, service_date, starts_at, ends_at, capacity, booking_deadline)
       VALUES ($1, $2, 'LUNCH', '2027-11-22', '2027-11-22T11:30:00+02:00', '2027-11-22T12:00:00+02:00', 20, '2027-11-22T11:00:00+02:00')
       RETURNING id`,
      [eventId, locId]
    );
    const mpSafeRes = await db.query<{ id: string }>(
      `INSERT INTO meal_periods (event_id, location_id, meal_type, service_date, starts_at, ends_at, capacity, booking_deadline)
       VALUES ($1, $2, 'LUNCH', '2027-11-22', '2027-11-22T13:30:00+02:00', '2027-11-22T14:00:00+02:00', 20, '2027-11-22T13:00:00+02:00')
       RETURNING id`,
      [eventId, locId]
    );
    const mpOverlapId = mpOverlapRes.rows[0].id;
    const mpSafeId = mpSafeRes.rows[0].id;
    createdMealPeriodIds.push(mpOverlapId, mpSafeId);

    // With 2 active on Shift 1 and min_coverage = 2, v1 booking 11:30 is BLOCKED
    const blockedMealRes = await fetch(`${baseUrl}/api/v1/meals/reservations`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${v1.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `mblk-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ mealPeriodId: mpOverlapId }),
    });
    assert.equal(blockedMealRes.status, 409);
    const blockedErr = (await blockedMealRes.json()) as {
      code: string;
      alternatives: { mealPeriodId: string }[];
    };
    assert.equal(blockedErr.code, 'MEAL_COVERAGE_CONFLICT');
    assert.ok(blockedErr.alternatives.some((a) => a.mealPeriodId === mpSafeId));

    // Add v3 to Shift 1 (active = 3 >= min_coverage 2 + 1) -> v1 can now book 11:30, v2 still blocked!
    const v3Book = await fetch(`${baseUrl}/api/v1/shifts/${s1Id}/book`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${v3.accessToken}`,
        'idempotency-key': `b3-${crypto.randomUUID()}`,
      },
    });
    assert.equal(v3Book.status, 201);

    const v1MealOk = await fetch(`${baseUrl}/api/v1/meals/reservations`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${v1.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `mok1-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ mealPeriodId: mpOverlapId }),
    });
    assert.equal(v1MealOk.status, 201);

    const v2MealBlocked = await fetch(`${baseUrl}/api/v1/meals/reservations`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${v2.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `mblk2-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ mealPeriodId: mpOverlapId }),
    });
    assert.equal(v2MealBlocked.status, 409);

    // v2 books the safe post-shift 13:30 slot -> 201
    const v2MealSafe = await fetch(`${baseUrl}/api/v1/meals/reservations`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${v2.accessToken}`,
        'content-type': 'application/json',
        'idempotency-key': `mok2-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ mealPeriodId: mpSafeId }),
    });
    assert.equal(v2MealSafe.status, 201);

    // Dietary privacy: Volunteer Lead cannot access catering summary (403); Staff can (200)
    const leadCatRes = await fetch(`${baseUrl}/api/v1/meals/catering-summary`, {
      headers: { authorization: `Bearer ${vleadAuth.accessToken}` },
    });
    assert.equal(leadCatRes.status, 403);

    const staffCatRes = await fetch(`${baseUrl}/api/v1/meals/catering-summary`, {
      headers: { authorization: `Bearer ${staffAuth.accessToken}` },
    });
    assert.equal(staffCatRes.status, 200);
  });
});
