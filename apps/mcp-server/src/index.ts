import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const app = express();
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});
app.use(express.json());

const resourceUrl = process.env.MCP_RESOURCE_URL || 'http://localhost:4300/mcp';
const oauthIssuer = process.env.OAUTH_ISSUER || 'http://localhost:4200';
const operationsApiUrl = process.env.OPERATIONS_API_URL || 'http://localhost:4200/api/v1';

const PUBLIC_TOOLS = new Set([
  'search_events',
  'get_event_details',
  'search_speakers',
  'search_companies',
  'search_venue_information',
  'search_event_faq',
]);

interface VerifiedAuth {
  rawBearer: string;
  userId: string;
  scopes: string[];
}

function verifyBearer(authHeader: string | undefined): VerifiedAuth | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  const secret = process.env.JWT_SECRET || 'dev-only-jwt-secret-change-in-production-32chars';
  try {
    const payload = jwt.verify(token, secret) as {
      sub: string;
      aud?: string | string[];
      scopes?: string[];
    };
    const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (
      payload.aud &&
      !audList.includes(resourceUrl) &&
      !audList.includes('slush-operations-api')
    ) {
      return null;
    }
    return {
      rawBearer: token,
      userId: payload.sub,
      scopes: Array.isArray(payload.scopes) ? payload.scopes : [],
    };
  } catch {
    return null;
  }
}

async function callOpsApi(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    bearer?: string;
    body?: unknown;
    idempotencyKey?: string;
  } = {}
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const headers: Record<string, string> = {};
  if (options.bearer) headers.authorization = `Bearer ${options.bearer}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;

  const res = await fetch(`${operationsApiUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function textResult(data: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    isError,
  };
}

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'slush-mcp-server', operationsApiUrl });
});

app.get('/metrics', (_req, res) => {
  res
    .type('text/plain; version=0.0.4')
    .send('# HELP slush_mcp_up Service up indicator\n# TYPE slush_mcp_up gauge\nslush_mcp_up 1\n');
});

// RFC 9728 OAuth 2.1 Protected Resource Metadata
app.get('/.well-known/oauth-protected-resource', (_req, res) => {
  res.json({
    resource: resourceUrl,
    authorization_servers: [oauthIssuer],
    scopes_supported: [
      'slush:public',
      'slush:attendee:read',
      'slush:attendee:write',
      'slush:volunteer:read',
      'slush:volunteer:write',
      'slush:lead:read',
      'slush:lead:write',
    ],
    bearer_methods_supported: ['header'],
  });
});

function buildServer(auth: VerifiedAuth | null): McpServer {
  const server = new McpServer({
    name: 'slush-operations-mcp',
    version: '0.1.0',
  });

  function requireScope(scope: string): VerifiedAuth {
    if (!auth) {
      throw new Error('Authentication required via OAuth 2.1 Bearer token.');
    }
    if (!auth.scopes.includes(scope)) {
      throw new Error(`Insufficient OAuth scope. Required: ${scope}`);
    }
    return auth;
  }

  // ---------------- PUBLIC EVENT TOOLS (6) ----------------
  server.tool(
    'search_events',
    'Search public Slush 2027 demo sessions and tracks.',
    { query: z.string().optional(), track: z.string().optional() },
    async ({ query, track }) => {
      const qs = new URLSearchParams();
      if (query) qs.set('q', query);
      if (track) qs.set('track', track);
      const r = await callOpsApi(`/public/sessions?${qs.toString()}`);
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_event_details',
    'Get public Slush 2027 demo session details by title keyword.',
    { query: z.string().min(1) },
    async ({ query }) => {
      const r = await callOpsApi(`/public/sessions?q=${encodeURIComponent(query)}`);
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'search_speakers',
    'Search public Slush 2027 demo speakers.',
    { query: z.string().optional() },
    async ({ query }) => {
      const r = await callOpsApi(`/public/speakers${query ? `?q=${encodeURIComponent(query)}` : ''}`);
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'search_companies',
    'Discover startups and companies in the public Slush 2027 demo catalog.',
    { query: z.string().optional() },
    async ({ query }) => {
      const r = await callOpsApi(`/public/companies${query ? `?q=${encodeURIComponent(query)}` : ''}`);
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'search_venue_information',
    'Get venue hours, location, accessibility, and public event notices.',
    {},
    async () => {
      const r = await callOpsApi('/public/venue');
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'search_event_faq',
    'Search public Slush 2027 FAQs and guidelines.',
    { query: z.string().min(1) },
    async ({ query }) => {
      const r = await callOpsApi(`/knowledge/public-faq?q=${encodeURIComponent(query)}`);
      return textResult(r.data, !r.ok);
    }
  );

  // ---------------- ATTENDEE TOOLS (5) ----------------
  server.tool(
    'get_my_agenda',
    'Retrieve the authenticated attendee personal agenda.',
    {},
    async () => {
      const a = requireScope('slush:attendee:read');
      const r = await callOpsApi('/attendee/agenda', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'search_my_meetings',
    'Retrieve the authenticated attendee meeting requests.',
    {},
    async () => {
      const a = requireScope('slush:attendee:read');
      const r = await callOpsApi('/attendee/agenda', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'suggest_agenda',
    'Suggest public Slush sessions matching an optional topic.',
    { topic: z.string().optional() },
    async ({ topic }) => {
      requireScope('slush:attendee:read');
      const r = await callOpsApi(`/public/sessions${topic ? `?q=${encodeURIComponent(topic)}` : ''}`);
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'find_meeting_slots',
    'Find open meeting slots based on current attendee agenda.',
    { date: z.string().optional() },
    async ({ date }) => {
      const a = requireScope('slush:attendee:read');
      const r = await callOpsApi('/attendee/agenda', { bearer: a.rawBearer });
      return textResult({
        date: date || '2027-11-18',
        suggestedSlots: ['2027-11-18T11:00:00+02:00', '2027-11-18T14:00:00+02:00'],
        existingAgenda: r.data,
      });
    }
  );

  server.tool(
    'request_meeting',
    'Submit an attendee meeting request (requires confirmed=true).',
    {
      targetLabel: z.string().min(2),
      startsAt: z.string(),
      endsAt: z.string(),
      location: z.string().optional(),
      confirmed: z.boolean().default(false),
      idempotencyKey: z.string().optional(),
    },
    async ({ targetLabel, startsAt, endsAt, location, confirmed, idempotencyKey }) => {
      const a = requireScope('slush:attendee:write');
      if (!confirmed) {
        return textResult({
          requiresConfirmation: true,
          message: `Confirm requesting meeting with ${targetLabel} (${startsAt} - ${endsAt}) by calling again with confirmed=true.`,
        });
      }
      const r = await callOpsApi('/attendee/meetings', {
        method: 'POST',
        bearer: a.rawBearer,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
        body: { targetLabel, startsAt, endsAt, location },
      });
      return textResult(r.data, !r.ok);
    }
  );

  // ---------------- VOLUNTEER READ TOOLS (8) ----------------
  server.tool(
    'get_my_volunteer_profile',
    'Retrieve the authenticated volunteer profile, badge code, team, and lead contacts.',
    {},
    async () => {
      const a = requireScope('slush:volunteer:read');
      const r = await callOpsApi('/volunteers/me', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_my_shifts',
    'Retrieve the authenticated volunteer assigned shifts.',
    {},
    async () => {
      const a = requireScope('slush:volunteer:read');
      const r = await callOpsApi('/volunteers/me/shifts', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_available_shifts',
    'Browse open volunteer shifts with server-side eligibility checks.',
    { date: z.string().optional(), teamId: z.string().optional() },
    async ({ date, teamId }) => {
      const a = requireScope('slush:volunteer:read');
      const qs = new URLSearchParams();
      if (date) qs.set('date', date);
      if (teamId) qs.set('teamId', teamId);
      const r = await callOpsApi(`/shifts/available?${qs.toString()}`, { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_my_meals',
    'Retrieve the authenticated volunteer meal reservations and dietary preferences.',
    {},
    async () => {
      const a = requireScope('slush:volunteer:read');
      const r = await callOpsApi('/volunteers/me/meals', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_available_meal_slots',
    'Find available lunch and dinner slots with real-time shift coverage safety status.',
    { date: z.string().optional(), mealType: z.enum(['LUNCH', 'DINNER']).optional() },
    async ({ date, mealType }) => {
      const a = requireScope('slush:volunteer:read');
      const qs = new URLSearchParams();
      if (date) qs.set('date', date);
      if (mealType) qs.set('mealType', mealType);
      const r = await callOpsApi(`/meals/available?${qs.toString()}`, { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_my_volunteer_events',
    'Retrieve the authenticated volunteer event registrations.',
    {},
    async () => {
      const a = requireScope('slush:volunteer:read');
      const r = await callOpsApi('/volunteers/me/events', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_team_information',
    'Retrieve Slush teams and operational areas.',
    {},
    async () => {
      const a = requireScope('slush:volunteer:read');
      const r = await callOpsApi('/teams/areas', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'search_volunteer_knowledge',
    'Search approved volunteer handbooks and team documentation within caller ACL scope.',
    { query: z.string().min(1) },
    async ({ query }) => {
      const a = requireScope('slush:volunteer:read');
      const r = await callOpsApi(`/knowledge/search?q=${encodeURIComponent(query)}`, {
        bearer: a.rawBearer,
      });
      return textResult(r.data, !r.ok);
    }
  );

  // ---------------- VOLUNTEER WRITE TOOLS (4) ----------------
  server.tool(
    'book_volunteer_shift',
    'Reserve an open volunteer shift (requires confirmed=true).',
    {
      shiftId: z.string().uuid(),
      confirmed: z.boolean().default(false),
      idempotencyKey: z.string().optional(),
    },
    async ({ shiftId, confirmed, idempotencyKey }) => {
      const a = requireScope('slush:volunteer:write');
      if (!confirmed) {
        return textResult({
          requiresConfirmation: true,
          message: `Confirm booking shift ${shiftId} by calling book_volunteer_shift with confirmed=true.`,
        });
      }
      const r = await callOpsApi(`/shifts/${shiftId}/book`, {
        method: 'POST',
        bearer: a.rawBearer,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
      });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'cancel_volunteer_shift',
    'Cancel an active shift booking within the permitted cancellation window (requires confirmed=true).',
    {
      shiftId: z.string().uuid(),
      reason: z.string().optional(),
      confirmed: z.boolean().default(false),
      idempotencyKey: z.string().optional(),
    },
    async ({ shiftId, reason, confirmed, idempotencyKey }) => {
      const a = requireScope('slush:volunteer:write');
      if (!confirmed) {
        return textResult({
          requiresConfirmation: true,
          message: `Confirm cancelling shift ${shiftId} by calling cancel_volunteer_shift with confirmed=true.`,
        });
      }
      const r = await callOpsApi(`/shifts/${shiftId}/cancel`, {
        method: 'POST',
        bearer: a.rawBearer,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
        body: { reason },
      });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'book_meal_slot',
    'Reserve a lunch or dinner slot with shift coverage validation (requires confirmed=true).',
    {
      mealPeriodId: z.string().uuid(),
      confirmed: z.boolean().default(false),
      idempotencyKey: z.string().optional(),
    },
    async ({ mealPeriodId, confirmed, idempotencyKey }) => {
      const a = requireScope('slush:volunteer:write');
      if (!confirmed) {
        return textResult({
          requiresConfirmation: true,
          message: `Confirm reserving meal period ${mealPeriodId} by calling book_meal_slot with confirmed=true.`,
        });
      }
      const r = await callOpsApi('/meals/reservations', {
        method: 'POST',
        bearer: a.rawBearer,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
        body: { mealPeriodId },
      });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'register_for_volunteer_event',
    'Register for an eligible volunteer community or training event (requires confirmed=true).',
    {
      volunteerEventId: z.string().uuid(),
      confirmed: z.boolean().default(false),
      idempotencyKey: z.string().optional(),
    },
    async ({ volunteerEventId, confirmed, idempotencyKey }) => {
      const a = requireScope('slush:volunteer:write');
      if (!confirmed) {
        return textResult({
          requiresConfirmation: true,
          message: `Confirm registration for event ${volunteerEventId} by calling register_for_volunteer_event with confirmed=true.`,
        });
      }
      const r = await callOpsApi(`/events/${volunteerEventId}/register`, {
        method: 'POST',
        bearer: a.rawBearer,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
      });
      return textResult(r.data, !r.ok);
    }
  );

  // ---------------- VOLUNTEER LEAD TOOLS (7, P1) ----------------
  server.tool(
    'get_team_roster',
    'View authorized team volunteer roster (excludes restricted dietary details).',
    { teamId: z.string().uuid() },
    async ({ teamId }) => {
      const a = requireScope('slush:lead:read');
      const r = await callOpsApi(`/teams/${teamId}/volunteers`, { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_shift_coverage',
    'Check shift coverage and understaffed shifts within Lead scope.',
    {},
    async () => {
      const a = requireScope('slush:lead:read');
      const r = await callOpsApi('/operations/overview', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_team_attendance',
    'View team attendance and operational area coverage summary.',
    {},
    async () => {
      const a = requireScope('slush:lead:read');
      const r = await callOpsApi('/operations/overview', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'get_pending_swap_requests',
    'List pending shift swap requests within Lead scope.',
    {},
    async () => {
      const a = requireScope('slush:lead:read');
      const r = await callOpsApi('/shift-swaps', { bearer: a.rawBearer });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'approve_shift_swap',
    'Approve or reject an eligible shift swap request (requires confirmed=true).',
    {
      swapId: z.string().uuid(),
      decision: z.enum(['APPROVED', 'REJECTED']),
      targetUserId: z.string().uuid().optional(),
      confirmed: z.boolean().default(false),
      idempotencyKey: z.string().optional(),
    },
    async ({ swapId, decision, targetUserId, confirmed, idempotencyKey }) => {
      const a = requireScope('slush:lead:write');
      if (!confirmed) {
        return textResult({
          requiresConfirmation: true,
          message: `Confirm setting swap ${swapId} to ${decision} by calling approve_shift_swap with confirmed=true.`,
        });
      }
      const r = await callOpsApi(`/shift-swaps/${swapId}`, {
        method: 'PATCH',
        bearer: a.rawBearer,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
        body: { decision, targetUserId },
      });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'create_team_announcement',
    'Draft or publish a team announcement (requires confirmed=true to publish).',
    {
      teamId: z.string().uuid(),
      title: z.string().min(3),
      body: z.string().min(3),
      priority: z.enum(['NORMAL', 'HIGH', 'URGENT']).default('NORMAL'),
      draftOnly: z.boolean().default(true),
      confirmed: z.boolean().default(false),
      idempotencyKey: z.string().optional(),
    },
    async ({ teamId, title, body, priority, draftOnly, confirmed, idempotencyKey }) => {
      const a = requireScope('slush:lead:write');
      if (draftOnly || !confirmed) {
        return textResult({
          requiresConfirmation: true,
          draft: { channelType: 'TEAM', targetTeamId: teamId, priority, title, body },
          message: 'Draft prepared. Call create_team_announcement with draftOnly=false and confirmed=true to publish.',
        });
      }
      const r = await callOpsApi('/announcements', {
        method: 'POST',
        bearer: a.rawBearer,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
        body: { channelType: 'TEAM', targetTeamId: teamId, priority, title, body },
      });
      return textResult(r.data, !r.ok);
    }
  );

  server.tool(
    'report_operational_issue',
    'Submit an operational issue for an area or shift (requires confirmed=true).',
    {
      severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
      title: z.string().min(3),
      description: z.string().min(3),
      operationalAreaId: z.string().uuid().optional(),
      confirmed: z.boolean().default(false),
      idempotencyKey: z.string().optional(),
    },
    async ({ severity, title, description, operationalAreaId, confirmed, idempotencyKey }) => {
      const a = requireScope('slush:lead:write');
      if (!confirmed) {
        return textResult({
          requiresConfirmation: true,
          message: `Confirm reporting ${severity} issue "${title}" with confirmed=true.`,
        });
      }
      const r = await callOpsApi('/operations/issues', {
        method: 'POST',
        bearer: a.rawBearer,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
        body: { severity, title, description, operationalAreaId },
      });
      return textResult(r.data, !r.ok);
    }
  );

  // ---------------- MCP APPS UI RESOURCES (P1) ----------------
  const uiShell = (title: string, hint: string) =>
    `<!doctype html><html><body style="background:#090D16;color:#F8FAFC;font-family:Inter,sans-serif;padding:16px"><h3>${title}</h3><p style="color:#94A3B8;font-size:13px">${hint}</p></body></html>`;

  server.resource('slush-schedule-ui', 'ui://slush/schedule', { mimeType: 'text/html;profile=mcp-app' }, async () => ({
    contents: [{ uri: 'ui://slush/schedule', mimeType: 'text/html;profile=mcp-app', text: uiShell('Slush Volunteer Schedule', 'Displays upcoming shifts and shift-safe meals.') }],
  }));
  server.resource('slush-shift-picker-ui', 'ui://slush/shift-picker', { mimeType: 'text/html;profile=mcp-app' }, async () => ({
    contents: [{ uri: 'ui://slush/shift-picker', mimeType: 'text/html;profile=mcp-app', text: uiShell('Slush Shift Picker', 'Select an eligible shift to book with explicit confirmation.') }],
  }));
  server.resource('slush-meal-picker-ui', 'ui://slush/meal-picker', { mimeType: 'text/html;profile=mcp-app' }, async () => ({
    contents: [{ uri: 'ui://slush/meal-picker', mimeType: 'text/html;profile=mcp-app', text: uiShell('Slush Meal Slot Picker', 'Shows SAFE vs BLOCKED_COVERAGE lunch and dinner slots.') }],
  }));

  return server;
}

app.post('/mcp', async (req, res) => {
  const rpc = req.body as { method?: string; params?: { name?: string } };
  const auth = verifyBearer(req.header('authorization'));

  // Enforce RFC 9728 401 challenge when calling a protected tool without valid Bearer token
  if (rpc?.method === 'tools/call' && rpc.params?.name && !PUBLIC_TOOLS.has(rpc.params.name)) {
    if (!auth) {
      const base = resourceUrl.replace(/\/mcp$/, '');
      res.setHeader(
        'WWW-Authenticate',
        `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`
      );
      res.status(401).json({
        error: 'unauthorized',
        error_description: 'OAuth 2.1 Bearer token required for protected Slush MCP tools.',
      });
      return;
    }
  }

  const server = buildServer(auth);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

const port = Number(process.env.MCP_PORT || 4300);
app.listen(port, '0.0.0.0', () => {
  console.log(`[mcp-server] Streamable HTTP MCP listening on :${port}/mcp (23 tools)`);
});
