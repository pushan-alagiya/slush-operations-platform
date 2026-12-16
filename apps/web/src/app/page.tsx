'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { DEMO_PERSONAS, loginDemoPersona } from '../lib/api';

export default function HomePage() {
  const router = useRouter();

  async function enterAs(email: string, home: string) {
    await loginDemoPersona(email);
    router.push(home);
  }

  return (
    <main style={{ maxWidth: 1080, margin: '0 auto', padding: '64px 24px' }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
          gap: 40,
          alignItems: 'start',
        }}
      >
        <div>
          <span className="badge" style={{ marginBottom: 18 }}>Slush 2027 · Synthetic Prototype</span>
          <h1 style={{ fontSize: 38, lineHeight: 1.12, margin: '0 0 16px' }}>
            Volunteer operations, shift-aware meals &amp; Remote MCP in one workspace.
          </h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: 15, lineHeight: 1.65, margin: '0 0 28px' }}>
            See everyone who&apos;s scheduled, protect post coverage during lunch windows, check in
            via opaque QR passes, and connect Claude or ChatGPT over OAuth 2.1.
          </p>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Link className="btn btn-primary" href="/login">
              Sign in
            </Link>
            <Link className="btn" href="/apply">
              Apply as Volunteer
            </Link>
            <Link className="btn" href="/attendee">
              Program &amp; MCP
            </Link>
            <Link className="btn" href="/mcp">
              MCP Studio
            </Link>
          </div>
        </div>

        <div className="card" style={{ padding: 22 }}>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Enter Demo Sandbox</div>
          <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '0 0 16px' }}>
            Select an operational role to inspect scoped permissions and live workflows.
          </p>

          <div style={{ display: 'grid', gap: 8 }}>
            {DEMO_PERSONAS.map((p) => (
              <button
                key={p.email}
                onClick={() => void enterAs(p.email, p.home)}
                className="slot-row"
              >
                <div>
                  <div style={{ fontWeight: 500 }}>{p.label}</div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                    {p.email}
                  </div>
                </div>
                <ArrowRight size={14} color="#A1A1AA" />
              </button>
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
