export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4200/api/v1';

export const DEMO_PERSONAS = [
  { email: 'vol.prod@demo.slush.internal', label: 'Production Volunteer', home: '/volunteer' },
  { email: 'vlead.info@demo.slush.internal', label: 'Info Desk Volunteer Lead', home: '/lead' },
  { email: 'lead.prod@demo.slush.internal', label: 'Production Team Lead', home: '/staff' },
  { email: 'staff@demo.slush.internal', label: 'Slush Staff', home: '/staff' },
  { email: 'attendee@demo.slush.internal', label: 'Attendee', home: '/attendee' },
  { email: 'auditor@demo.slush.internal', label: 'Read-Only Auditor', home: '/staff' },
] as const;

const TOKEN_KEY = 'slush_access_token';

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(TOKEN_KEY, token);
  }
}

export function clearToken(): void {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(TOKEN_KEY);
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly detail: string,
    public readonly alternatives?: { mealPeriodId: string; startsAt: string; endsAt: string; remainingCapacity: number }[]
  ) {
    super(detail);
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { idempotent?: boolean } = {}
): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.idempotent && !headers.has('Idempotency-Key')) {
    headers.set('Idempotency-Key', crypto.randomUUID());
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let errBody: Record<string, unknown> = {};
    try {
      errBody = (await res.json()) as Record<string, unknown>;
    } catch {
      // ignore
    }
    throw new ApiError(
      res.status,
      String(errBody.code || `HTTP_${res.status}`),
      String(errBody.detail || errBody.title || res.statusText),
      Array.isArray(errBody.alternatives)
        ? (errBody.alternatives as ApiError['alternatives'])
        : undefined
    );
  }

  return res.json() as Promise<T>;
}

export async function loginDemoPersona(email: string, password = 'SlushDemo2027!') {
  const res = await apiFetch<{ accessToken: string; user: { id: string; email: string; fullName: string } }>(
    '/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }
  );
  setToken(res.accessToken);
  return res;
}
