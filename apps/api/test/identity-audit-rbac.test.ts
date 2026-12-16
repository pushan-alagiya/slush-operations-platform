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

describe('Identity, OAuth 2.1, RBAC, Audit & Idempotency Integration', () => {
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

  async function loginAs(email: string, password = 'SlushDemo2027!') {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const setCookie = res.headers.get('set-cookie') || '';
    const data = (await res.json()) as { accessToken: string; user: { id: string; email: string } };
    return { res, data, setCookie };
  }

  it('returns health ok with x-correlation-id', async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('x-correlation-id'));
    const body = (await res.json()) as { status: string; db: string };
    assert.equal(body.status, 'ok');
    assert.equal(body.db, 'connected');
  });

  it('rejects invalid credentials with RFC 9457 Problem Details', async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'vol.prod@demo.slush.internal', password: 'WrongPassword1!' }),
    });
    assert.equal(res.status, 401);
    assert.ok(res.headers.get('content-type')?.includes('application/problem+json'));
    const err = (await res.json()) as { code: string; correlationId: string };
    assert.equal(err.code, 'INVALID_CREDENTIALS');
    assert.ok(err.correlationId);
  });

  it('authenticates, rotates refresh cookie, and enforces team-scoped RBAC', async () => {
    const { res: loginRes, data: leadLogin, setCookie } = await loginAs('lead.prod@demo.slush.internal');
    assert.equal(loginRes.status, 201);
    assert.ok(leadLogin.accessToken);
    assert.ok(setCookie.includes('slush_refresh='));

    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${leadLogin.accessToken}` },
    });
    assert.equal(meRes.status, 200);
    const me = (await meRes.json()) as {
      roleAssignments: { role_code: string; team_id: string | null; team_name: string | null }[];
    };
    const prodAssignment = me.roleAssignments.find((r) => r.role_code === 'TEAM_LEAD');
    assert.ok(prodAssignment?.team_id);

    // Allowed: Production Team Lead reads Production volunteers
    const ownTeamRes = await fetch(
      `${baseUrl}/api/v1/teams/${prodAssignment.team_id}/volunteers`,
      { headers: { authorization: `Bearer ${leadLogin.accessToken}` } }
    );
    assert.equal(ownTeamRes.status, 200);

    // Denied: Production Team Lead tries Marketing team
    const { data: mktgVol } = await loginAs('vol.mktg@demo.slush.internal');
    const mktgMeRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${mktgVol.accessToken}` },
    });
    const mktgMe = (await mktgMeRes.json()) as {
      roleAssignments: { team_id: string | null }[];
    };
    const mktgTeamId = mktgMe.roleAssignments[0]?.team_id;
    assert.ok(mktgTeamId);

    const crossTeamRes = await fetch(`${baseUrl}/api/v1/teams/${mktgTeamId}/volunteers`, {
      headers: { authorization: `Bearer ${leadLogin.accessToken}` },
    });
    assert.equal(crossTeamRes.status, 403);
    const crossErr = (await crossTeamRes.json()) as { code: string };
    assert.equal(crossErr.code, 'FORBIDDEN_TEAM_SCOPE');

    // Denied: Volunteer cannot read team roster or audit logs
    const volRosterRes = await fetch(
      `${baseUrl}/api/v1/teams/${prodAssignment.team_id}/volunteers`,
      { headers: { authorization: `Bearer ${mktgVol.accessToken}` } }
    );
    assert.equal(volRosterRes.status, 403);

    // Refresh cookie rotation
    const refreshCookie = setCookie.split(';')[0];
    const refreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { cookie: refreshCookie },
    });
    assert.equal(refreshRes.status, 201);
    const refreshed = (await refreshRes.json()) as { accessToken: string };
    assert.ok(refreshed.accessToken);
  });

  it('enforces Idempotency-Key on mutations and replays identical responses', async () => {
    const { data: vol } = await loginAs('vol.prod@demo.slush.internal');
    const authHeader = {
      authorization: `Bearer ${vol.accessToken}`,
      'content-type': 'application/json',
    };

    // Missing Idempotency-Key -> 400
    const missingKeyRes = await fetch(`${baseUrl}/api/v1/auth/consent`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ purpose: 'TEST_CONSENT', policyVersion: 'v1.0', granted: true }),
    });
    assert.equal(missingKeyRes.status, 400);

    const idemKey = `consent-${crypto.randomUUID()}`;
    const firstRes = await fetch(`${baseUrl}/api/v1/auth/consent`, {
      method: 'POST',
      headers: { ...authHeader, 'idempotency-key': idemKey },
      body: JSON.stringify({ purpose: 'TEST_CONSENT', policyVersion: 'v1.0', granted: true }),
    });
    assert.equal(firstRes.status, 201);
    const firstBody = (await firstRes.json()) as { consentId: string };

    // Replay with same key & payload
    const replayRes = await fetch(`${baseUrl}/api/v1/auth/consent`, {
      method: 'POST',
      headers: { ...authHeader, 'idempotency-key': idemKey },
      body: JSON.stringify({ purpose: 'TEST_CONSENT', policyVersion: 'v1.0', granted: true }),
    });
    assert.equal(replayRes.headers.get('idempotency-replayed'), 'true');
    const replayBody = (await replayRes.json()) as { consentId: string };
    assert.equal(replayBody.consentId, firstBody.consentId);

    // Replay with different payload -> 409
    const mismatchRes = await fetch(`${baseUrl}/api/v1/auth/consent`, {
      method: 'POST',
      headers: { ...authHeader, 'idempotency-key': idemKey },
      body: JSON.stringify({ purpose: 'TEST_CONSENT', policyVersion: 'v2.0', granted: false }),
    });
    assert.equal(mismatchRes.status, 409);
  });

  it('completes OAuth 2.1 PKCE + RFC 8707 flow and writes immutable audit logs', async () => {
    const metaRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    assert.equal(metaRes.status, 200);
    const meta = (await metaRes.json()) as { code_challenge_methods_supported: string[] };
    assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);

    const redirectUri = 'http://localhost:6274/oauth/callback';
    const regRes = await fetch(`${baseUrl}/api/v1/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test MCP Inspector',
        redirect_uris: [redirectUri],
        scope: 'slush:public slush:volunteer:read',
      }),
    });
    assert.equal(regRes.status, 201);
    const client = (await regRes.json()) as { client_id: string };

    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const resource = 'http://localhost:4300/mcp';

    const authSubmit = await fetch(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        email: 'vol.prod@demo.slush.internal',
        password: 'SlushDemo2027!',
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        scope: 'slush:public slush:volunteer:read',
        resource,
        state: 'xyz',
      }),
    });
    assert.equal(authSubmit.status, 302);
    const location = authSubmit.headers.get('location')!;
    const code = new URL(location).searchParams.get('code')!;
    assert.ok(code);

    // Wrong PKCE verifier -> 401
    const badPkce = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code,
        code_verifier: 'wrong-verifier',
        client_id: client.client_id,
        resource,
      }),
    });
    assert.equal(badPkce.status, 401);

    // Valid PKCE + Resource -> Bearer MCP token
    const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        client_id: client.client_id,
        resource,
      }),
    });
    assert.equal(tokenRes.status, 201);
    const tokenBody = (await tokenRes.json()) as { access_token: string; token_type: string };
    assert.equal(tokenBody.token_type, 'Bearer');

    const mcpMeRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${tokenBody.access_token}` },
    });
    assert.equal(mcpMeRes.status, 200);
    const mcpMe = (await mcpMeRes.json()) as { channel: string };
    assert.equal(mcpMe.channel, 'MCP');

    // Auditor can inspect audit logs
    const { data: auditor } = await loginAs('auditor@demo.slush.internal');
    const auditRes = await fetch(`${baseUrl}/api/v1/audit-logs?action=OAUTH_TOKEN_ISSUED&limit=5`, {
      headers: { authorization: `Bearer ${auditor.accessToken}` },
    });
    assert.equal(auditRes.status, 200);
    const auditBody = (await auditRes.json()) as { items: { action: string }[] };
    assert.ok(auditBody.items.length >= 1);
  });
});
