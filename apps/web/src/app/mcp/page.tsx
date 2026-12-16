'use client';

import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Play, ShieldAlert, ShieldCheck, Terminal } from 'lucide-react';
import { AppShell } from '../../components/AppShell';
import { API_BASE, ApiError, apiFetch, getToken } from '../../lib/api';

const MCP_BASE = process.env.NEXT_PUBLIC_MCP_URL || 'http://localhost:4300';

interface ToolDef {
  name: string;
  group: 'Public' | 'Attendee' | 'Volunteer Read' | 'Volunteer Write' | 'Lead (P1)';
  mode: 'READ' | 'WRITE';
  scope: string;
  description: string;
  defaultArgs: Record<string, unknown>;
}

const MCP_TOOLS: ToolDef[] = [
  // Public (6)
  { name: 'search_events', group: 'Public', mode: 'READ', scope: 'slush:public', description: 'Search public Slush 2027 demo sessions and tracks.', defaultArgs: { query: '' } },
  { name: 'get_event_details', group: 'Public', mode: 'READ', scope: 'slush:public', description: 'Get session details by title keyword.', defaultArgs: { query: 'Infrastructure' } },
  { name: 'search_speakers', group: 'Public', mode: 'READ', scope: 'slush:public', description: 'Search public demo speakers.', defaultArgs: { query: '' } },
  { name: 'search_companies', group: 'Public', mode: 'READ', scope: 'slush:public', description: 'Discover startups in the public catalog.', defaultArgs: { query: '' } },
  { name: 'search_venue_information', group: 'Public', mode: 'READ', scope: 'slush:public', description: 'Get venue hours, accessibility, and notices.', defaultArgs: {} },
  { name: 'search_event_faq', group: 'Public', mode: 'READ', scope: 'slush:public', description: 'Search public Slush FAQs.', defaultArgs: { query: 'accessibility' } },
  // Attendee (5)
  { name: 'get_my_agenda', group: 'Attendee', mode: 'READ', scope: 'slush:attendee:read', description: 'Retrieve attendee personal agenda.', defaultArgs: {} },
  { name: 'search_my_meetings', group: 'Attendee', mode: 'READ', scope: 'slush:attendee:read', description: 'Retrieve attendee meeting requests.', defaultArgs: {} },
  { name: 'suggest_agenda', group: 'Attendee', mode: 'READ', scope: 'slush:attendee:read', description: 'Suggest sessions by topic.', defaultArgs: { topic: 'AI' } },
  { name: 'find_meeting_slots', group: 'Attendee', mode: 'READ', scope: 'slush:attendee:read', description: 'Find open meeting slots.', defaultArgs: { date: '2027-11-18' } },
  { name: 'request_meeting', group: 'Attendee', mode: 'WRITE', scope: 'slush:attendee:write', description: 'Submit meeting request (confirmation gated).', defaultArgs: { targetLabel: 'Aurora Systems 1', startsAt: '2027-11-18T11:00:00+02:00', endsAt: '2027-11-18T11:25:00+02:00', confirmed: false } },
  // Volunteer Read (8)
  { name: 'get_my_volunteer_profile', group: 'Volunteer Read', mode: 'READ', scope: 'slush:volunteer:read', description: 'Retrieve authenticated volunteer profile & badge.', defaultArgs: {} },
  { name: 'get_my_shifts', group: 'Volunteer Read', mode: 'READ', scope: 'slush:volunteer:read', description: 'Retrieve assigned shifts.', defaultArgs: {} },
  { name: 'get_available_shifts', group: 'Volunteer Read', mode: 'READ', scope: 'slush:volunteer:read', description: 'Browse eligible open shifts.', defaultArgs: {} },
  { name: 'get_my_meals', group: 'Volunteer Read', mode: 'READ', scope: 'slush:volunteer:read', description: 'Retrieve meal reservations & dietary prefs.', defaultArgs: {} },
  { name: 'get_available_meal_slots', group: 'Volunteer Read', mode: 'READ', scope: 'slush:volunteer:read', description: 'Find lunch/dinner slots with C_min coverage check.', defaultArgs: {} },
  { name: 'get_my_volunteer_events', group: 'Volunteer Read', mode: 'READ', scope: 'slush:volunteer:read', description: 'Retrieve volunteer event registrations.', defaultArgs: {} },
  { name: 'get_team_information', group: 'Volunteer Read', mode: 'READ', scope: 'slush:volunteer:read', description: 'Retrieve teams and operational areas.', defaultArgs: {} },
  { name: 'search_volunteer_knowledge', group: 'Volunteer Read', mode: 'READ', scope: 'slush:volunteer:read', description: 'Search ACL-filtered volunteer handbooks.', defaultArgs: { query: 'handbook' } },
  // Volunteer Write (4)
  { name: 'book_volunteer_shift', group: 'Volunteer Write', mode: 'WRITE', scope: 'slush:volunteer:write', description: 'Reserve an open shift (requires confirmed=true).', defaultArgs: { shiftId: '', confirmed: false } },
  { name: 'cancel_volunteer_shift', group: 'Volunteer Write', mode: 'WRITE', scope: 'slush:volunteer:write', description: 'Cancel an active shift booking.', defaultArgs: { shiftId: '', reason: 'Schedule change', confirmed: false } },
  { name: 'book_meal_slot', group: 'Volunteer Write', mode: 'WRITE', scope: 'slush:volunteer:write', description: 'Reserve a meal slot with C_min guard.', defaultArgs: { mealPeriodId: '', confirmed: false } },
  { name: 'register_for_volunteer_event', group: 'Volunteer Write', mode: 'WRITE', scope: 'slush:volunteer:write', description: 'Register for an eligible volunteer event.', defaultArgs: { volunteerEventId: '', confirmed: false } },
  // Lead P1 (7)
  { name: 'get_team_roster', group: 'Lead (P1)', mode: 'READ', scope: 'slush:lead:read', description: 'View scoped team roster (no dietary PII).', defaultArgs: { teamId: '' } },
  { name: 'get_shift_coverage', group: 'Lead (P1)', mode: 'READ', scope: 'slush:lead:read', description: 'Check shift coverage in Lead scope.', defaultArgs: {} },
  { name: 'get_team_attendance', group: 'Lead (P1)', mode: 'READ', scope: 'slush:lead:read', description: 'View team attendance summary.', defaultArgs: {} },
  { name: 'get_pending_swap_requests', group: 'Lead (P1)', mode: 'READ', scope: 'slush:lead:read', description: 'List pending shift swap requests.', defaultArgs: {} },
  { name: 'approve_shift_swap', group: 'Lead (P1)', mode: 'WRITE', scope: 'slush:lead:write', description: 'Approve or reject shift swap.', defaultArgs: { swapId: '', decision: 'APPROVED', confirmed: false } },
  { name: 'create_team_announcement', group: 'Lead (P1)', mode: 'WRITE', scope: 'slush:lead:write', description: 'Draft or publish a team announcement.', defaultArgs: { teamId: '', title: 'Shift Briefing', body: 'Meet 10m early at Info Point 2.', priority: 'NORMAL', draftOnly: true, confirmed: false } },
  { name: 'report_operational_issue', group: 'Lead (P1)', mode: 'WRITE', scope: 'slush:lead:write', description: 'Submit an operational issue.', defaultArgs: { severity: 'MEDIUM', title: 'Tablet battery low', description: 'Need spare charger at Info Desk.', confirmed: false } },
];

export default function McpStudioPage() {
  const [prmStatus, setPrmStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [clientName, setClientName] = useState('Slush Reviewer Connector');
  const [redirectUri, setRedirectUri] = useState('https://claude.ai/api/mcp/auth_callback');
  const [mintedClient, setMintedClient] = useState<{ client_id: string; scope: string } | null>(null);
  const [mintError, setMintError] = useState<string | null>(null);
  const [configTab, setConfigTab] = useState<'claude' | 'chatgpt' | 'inspector'>('claude');
  const [copied, setCopied] = useState(false);

  // Playground state
  const [selectedTool, setSelectedTool] = useState<ToolDef>(MCP_TOOLS[11]); // get_my_volunteer_profile
  const [argsJson, setArgsJson] = useState(JSON.stringify(MCP_TOOLS[11].defaultArgs, null, 2));
  const [useAuth, setUseAuth] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [wireTab, setWireTab] = useState<'result' | 'request' | 'raw'>('result');
  const [wireOut, setWireOut] = useState<{
    httpStatus: number;
    wwwAuthenticate?: string | null;
    requestBody: unknown;
    parsedResult: unknown;
    rawBody: string;
    durationMs: number;
  } | null>(null);

  useEffect(() => {
    fetch(`${MCP_BASE}/.well-known/oauth-protected-resource`)
      .then((r) => setPrmStatus(r.ok ? 'online' : 'offline'))
      .catch(() => setPrmStatus('offline'));
  }, []);

  function selectTool(t: ToolDef) {
    setSelectedTool(t);
    setArgsJson(JSON.stringify(t.defaultArgs, null, 2));
  }

  async function mintClient(e: React.FormEvent) {
    e.preventDefault();
    setMintError(null);
    try {
      const res = await apiFetch<{ client_id: string; scope: string }>('/oauth/register', {
        method: 'POST',
        body: JSON.stringify({
          client_name: clientName,
          redirect_uris: [redirectUri],
          scope: 'slush:public slush:volunteer:read slush:volunteer:write slush:lead:read',
        }),
      });
      setMintedClient(res);
    } catch (err) {
      setMintError(err instanceof ApiError ? err.detail : 'Failed to register OAuth client');
    }
  }

  async function executeTool(overrideArgs?: Record<string, unknown>) {
    setExecuting(true);
    const start = performance.now();
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = overrideArgs ?? (JSON.parse(argsJson || '{}') as Record<string, unknown>);
    } catch {
      setExecuting(false);
      return;
    }

    const requestBody = {
      jsonrpc: '2.0',
      id: Math.floor(Math.random() * 10000),
      method: 'tools/call',
      params: { name: selectedTool.name, arguments: parsedArgs },
    };

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (useAuth) {
      const tok = getToken();
      if (tok) headers.authorization = `Bearer ${tok}`;
    }

    try {
      const res = await fetch(`${MCP_BASE}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
      });
      const rawBody = await res.text();
      let parsedResult: unknown = rawBody;
      try {
        const dataLine = rawBody.split('\n').find((l) => l.startsWith('data:'));
        const rpc = JSON.parse(dataLine ? dataLine.slice(5).trim() : rawBody) as {
          result?: { content?: { text?: string }[] };
        };
        const innerText = rpc?.result?.content?.[0]?.text;
        parsedResult = innerText ? JSON.parse(innerText) : rpc;
      } catch {
        // leave rawBody fallback
      }

      setWireOut({
        httpStatus: res.status,
        wwwAuthenticate: res.headers.get('www-authenticate'),
        requestBody,
        parsedResult,
        rawBody,
        durationMs: Math.round(performance.now() - start),
      });
    } finally {
      setExecuting(false);
    }
  }

  const configSnippets: Record<'claude' | 'chatgpt' | 'inspector', string> = {
    claude: JSON.stringify(
      {
        connector_name: 'Slush 2027 Operations',
        remote_mcp_url: `${MCP_BASE}/mcp`,
        oauth_protected_resource: `${MCP_BASE}/.well-known/oauth-protected-resource`,
        oauth_authorization_server: `${API_BASE.replace('/api/v1', '')}/.well-known/oauth-authorization-server`,
        client_id: mintedClient?.client_id || 'slush-mcp-public-client',
        pkce: 'S256',
      },
      null,
      2
    ),
    chatgpt: JSON.stringify(
      {
        name: 'Slush Operations & Volunteer Hub',
        mcp_server_url: `${MCP_BASE}/mcp`,
        authentication: 'OAuth 2.1 (PKCE S256 + RFC 8707 Resource Indicator)',
        client_id: mintedClient?.client_id || 'slush-mcp-public-client',
        ui_resources: ['ui://slush/schedule', 'ui://slush/shift-picker', 'ui://slush/meal-picker'],
      },
      null,
      2
    ),
    inspector: `npx -y @modelcontextprotocol/inspector --cli ${MCP_BASE}/mcp --transport http --method tools/list`,
  };

  function copySnippet() {
    void navigator.clipboard.writeText(configSnippets[configTab]);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const needsConfirmBanner = Boolean(
    wireOut?.parsedResult &&
    typeof wireOut.parsedResult === 'object' &&
    (wireOut.parsedResult as { requiresConfirmation?: boolean }).requiresConfirmation === true
  );

  return (
    <AppShell
      section="attendee"
      title="MCP Connector Studio"
      subtitle="Mint OAuth 2.1 clients, export Claude/ChatGPT connector configs, and test all 30 Streamable HTTP tools live."
      actions={
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className={`badge ${prmStatus === 'online' ? 'badge-safe' : 'badge-danger'}`}>
            {prmStatus === 'online' ? <><span className="slot-dot" /> MCP :4300 Online</> : 'MCP Offline'}
          </span>
          <span className="badge mono">30 Tools · 3 UI Resources</span>
        </div>
      }
    >
      {/* Zone 1: OAuth 2.1 Client Minting + Connector Configs */}
      <div className="grid-cards" style={{ marginBottom: 22 }}>
        <div className="card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <KeyRound size={15} />
            <strong style={{ fontSize: 15 }}>OAuth 2.1 Dynamic Client Registration</strong>
            <span className="badge">RFC 7591</span>
          </div>
          <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '0 0 14px' }}>
            Register a public PKCE <code className="mono">S256</code> client against <code className="mono">/api/v1/oauth/register</code>.
          </p>

          <form onSubmit={(e) => void mintClient(e)} style={{ display: 'grid', gap: 10 }}>
            <div>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Client name</label>
              <input className="input" value={clientName} onChange={(e) => setClientName(e.target.value)} required />
            </div>
            <div>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Redirect URI</label>
              <select className="select mono" value={redirectUri} onChange={(e) => setRedirectUri(e.target.value)}>
                <option value="https://claude.ai/api/mcp/auth_callback">Claude (claude.ai/api/mcp/auth_callback)</option>
                <option value="https://chatgpt.com/connector_platform_oauth_redirect">ChatGPT (connector_platform_oauth_redirect)</option>
                <option value="http://localhost:6274/oauth/callback">MCP Inspector (localhost:6274/oauth/callback)</option>
              </select>
            </div>
            <button className="btn btn-primary" type="submit">Mint OAuth 2.1 Client</button>
          </form>

          {mintError && <div className="badge badge-danger" style={{ marginTop: 10 }}>{mintError}</div>}
          {mintedClient && (
            <div className="slot-row slot-row-available" style={{ marginTop: 12, cursor: 'default' }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Minted client_id</div>
                <div className="mono" style={{ fontSize: 12, fontWeight: 600 }}>{mintedClient.client_id}</div>
              </div>
              <span className="slot-dot" />
            </div>
          )}
        </div>

        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              {(['claude', 'chatgpt', 'inspector'] as const).map((tab) => (
                <button
                  key={tab}
                  className={`btn ${configTab === tab ? 'btn-primary' : ''}`}
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => setConfigTab(tab)}
                >
                  {tab === 'claude' ? 'Claude' : tab === 'chatgpt' ? 'ChatGPT' : 'MCP Inspector'}
                </button>
              ))}
            </div>
            <button className="btn" style={{ padding: '5px 10px', fontSize: 12 }} onClick={copySnippet}>
              {copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
            </button>
          </div>
          <pre
            className="mono"
            style={{
              background: 'var(--bg-canvas)',
              border: '1px solid var(--border-hairline)',
              borderRadius: 8,
              padding: 12,
              fontSize: 11,
              lineHeight: 1.55,
              overflowX: 'auto',
              margin: 0,
              color: 'var(--text-secondary)',
            }}
          >
            {configSnippets[configTab]}
          </pre>
        </div>
      </div>

      {/* Zone 2: 3-Pane Live Tool Playground */}
      <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
        <Terminal size={15} /> Live Streamable HTTP Tool Playground (30 Tools)
      </div>

      <div
        className="card"
        style={{
          padding: 0,
          overflow: 'hidden',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))',
        }}
      >
        {/* Pane 1: Tool Directory */}
        <div style={{ borderRight: '1px solid var(--border-hairline)', padding: 14, maxHeight: 540, overflowY: 'auto' }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>Select MCP Tool</div>
          <div style={{ display: 'grid', gap: 4 }}>
            {MCP_TOOLS.map((t) => {
              const active = selectedTool.name === t.name;
              return (
                <button
                  key={t.name}
                  onClick={() => selectTool(t)}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    padding: '7px 9px',
                    borderRadius: 6,
                    border: active ? '1px solid var(--slush-green-border)' : '1px solid transparent',
                    background: active ? 'var(--slush-green-bg)' : 'transparent',
                    color: active ? '#fff' : 'var(--text-secondary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                    fontSize: 12,
                  }}
                >
                  <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.name}</span>
                  <span className="badge" style={{ fontSize: 10, padding: '1px 5px' }}>
                    {t.mode === 'WRITE' ? 'Write' : 'Read'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Pane 2: Argument Builder & Auth Toggle */}
        <div style={{ borderRight: '1px solid var(--border-hairline)', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
              <span className="badge">{selectedTool.group}</span>
              <span className="badge mono">{selectedTool.scope}</span>
            </div>
            <div className="mono" style={{ fontSize: 15, fontWeight: 600 }}>{selectedTool.name}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>{selectedTool.description}</div>
          </div>

          <div className="card-elevated" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div style={{ fontSize: 12 }}>
              <div style={{ fontWeight: 500 }}>Auth Header</div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {useAuth ? (getToken() ? 'Using current session Bearer token' : 'No token in storage — sign in first') : 'Omitted (test 401 RFC 9728 challenge)'}
              </div>
            </div>
            <button
              className={`btn ${useAuth ? 'btn-primary' : ''}`}
              style={{ padding: '5px 10px', fontSize: 11 }}
              onClick={() => setUseAuth((v) => !v)}
            >
              {useAuth ? <><ShieldCheck size={12} /> Bearer On</> : <><ShieldAlert size={12} /> Unauth</>}
            </button>
          </div>

          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
              JSON Arguments
            </label>
            <textarea
              className="textarea mono"
              rows={8}
              style={{ fontSize: 12 }}
              value={argsJson}
              onChange={(e) => setArgsJson(e.target.value)}
            />
          </div>

          <button className="btn btn-primary" disabled={executing} onClick={() => void executeTool()}>
            <Play size={13} /> {executing ? 'Calling /mcp...' : 'Execute JSON-RPC Call'}
          </button>
        </div>

        {/* Pane 3: Live Wire Inspector */}
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 540, overflowY: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 6 }}>
              {(['result', 'request', 'raw'] as const).map((t) => (
                <button
                  key={t}
                  className={`btn ${wireTab === t ? 'btn-primary' : ''}`}
                  style={{ padding: '4px 9px', fontSize: 11 }}
                  onClick={() => setWireTab(t)}
                >
                  {t === 'result' ? 'Result' : t === 'request' ? 'JSON-RPC Req' : 'Raw Wire'}
                </button>
              ))}
            </div>
            {wireOut && (
              <span className={`badge mono ${wireOut.httpStatus === 200 ? 'badge-safe' : 'badge-danger'}`}>
                HTTP {wireOut.httpStatus} · {wireOut.durationMs}ms
              </span>
            )}
          </div>

          {wireOut?.wwwAuthenticate && (
            <div className="badge badge-warn mono" style={{ fontSize: 11, whiteSpace: 'normal', wordBreak: 'break-all' }}>
              WWW-Authenticate: {wireOut.wwwAuthenticate}
            </div>
          )}

          {needsConfirmBanner && (
            <div className="card-elevated" style={{ borderColor: 'var(--slush-green-border)' }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                Confirmation Gate Triggered (No State Mutated)
              </div>
              <button
                className="btn btn-primary"
                style={{ fontSize: 12, padding: '6px 10px' }}
                onClick={() => {
                  const cur = JSON.parse(argsJson || '{}') as Record<string, unknown>;
                  const next = { ...cur, confirmed: true, idempotencyKey: crypto.randomUUID() };
                  setArgsJson(JSON.stringify(next, null, 2));
                  void executeTool(next);
                }}
              >
                Approve &amp; Re-run with confirmed=true
              </button>
            </div>
          )}

          <pre
            className="mono"
            style={{
              flex: 1,
              background: 'var(--bg-canvas)',
              border: '1px solid var(--border-hairline)',
              borderRadius: 8,
              padding: 12,
              fontSize: 11,
              lineHeight: 1.5,
              overflow: 'auto',
              margin: 0,
              color: 'var(--text-secondary)',
            }}
          >
            {!wireOut
              ? 'Click "Execute JSON-RPC Call" to inspect live Streamable HTTP traffic.'
              : wireTab === 'result'
                ? JSON.stringify(wireOut.parsedResult, null, 2)
                : wireTab === 'request'
                  ? JSON.stringify(wireOut.requestBody, null, 2)
                  : wireOut.rawBody}
          </pre>
        </div>
      </div>
    </AppShell>
  );
}
