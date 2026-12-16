import http from 'k6/http';
import { check, sleep } from 'k6';

const API_BASE = __ENV.API_BASE || 'http://localhost:4200/api/v1';
const MCP_BASE = __ENV.MCP_BASE || 'http://localhost:4300';

export const options = {
  scenarios: {
    shift_browsing_burst: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '15s', target: 50 },
        { duration: '30s', target: 150 },
        { duration: '15s', target: 0 },
      ],
      exec: 'browseShifts',
    },
    mcp_public_search: {
      executor: 'constant-vus',
      vus: 25,
      duration: '30s',
      exec: 'mcpSearch',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<250', 'p(99)<500'],
  },
};

export function setup() {
  const loginRes = http.post(
    `${API_BASE}/auth/login`,
    JSON.stringify({ email: 'vol.prod@demo.slush.internal', password: 'SlushDemo2027!' }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  check(loginRes, { 'setup login ok': (r) => r.status === 201 });
  return { token: loginRes.json('accessToken') };
}

export function browseShifts(data) {
  const res = http.get(`${API_BASE}/shifts/available`, {
    headers: { Authorization: `Bearer ${data.token}` },
  });
  check(res, {
    'shifts 200': (r) => r.status === 200,
    'has x-correlation-id': (r) => Boolean(r.headers['X-Correlation-Id'] || r.headers['x-correlation-id']),
  });
  sleep(0.2);
}

export function mcpSearch() {
  const res = http.post(
    `${MCP_BASE}/mcp`,
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'search_events', arguments: {} },
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
    }
  );
  check(res, { 'mcp search 200': (r) => r.status === 200 });
  sleep(0.2);
}
