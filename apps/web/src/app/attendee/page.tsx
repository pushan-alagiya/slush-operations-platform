'use client';

import { useEffect, useState } from 'react';
import { MapPin, Terminal } from 'lucide-react';
import { AppShell } from '../../components/AppShell';
import { apiFetch } from '../../lib/api';

export default function AttendeePortalPage() {
  const [sessions, setSessions] = useState<{ id: string; title: string; stage_name: string; track: string; starts_at: string }[]>([]);
  const [venue, setVenue] = useState<{ venue: string; address: string; accessibility: string; notice: string } | null>(null);

  useEffect(() => {
    void Promise.all([
      apiFetch<{ sessions: { id: string; title: string; stage_name: string; track: string; starts_at: string }[] }>('/public/sessions'),
      apiFetch<{ venue: string; address: string; accessibility: string; notice: string }>('/public/venue'),
    ]).then(([s, v]) => {
      setSessions(s.sessions);
      setVenue(v);
    });
  }, []);

  return (
    <AppShell
      section="attendee"
      title="Program & Remote MCP"
      subtitle="Stay on top of stages and connect external AI assistants over OAuth 2.1."
    >
      <div className="grid-cards" style={{ marginBottom: 22 }}>
        <div className="card-hero">
          <span className="badge" style={{ marginBottom: 12 }}>Streamable HTTP · OAuth 2.1</span>
          <h2 style={{ fontSize: 19, margin: '0 0 8px' }}>Connect Claude or ChatGPT</h2>
          <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '0 0 12px' }}>
            Remote MCP endpoint: <code className="mono" style={{ color: '#fff' }}>http://localhost:4300/mcp</code>
          </p>
          <div className="card-elevated mono" style={{ fontSize: 11, color: 'var(--text-secondary)', display: 'flex', gap: 8, alignItems: 'center' }}>
            <Terminal size={14} />
            <span>&ldquo;Check my volunteer profile, show my shifts, and find a safe lunch slot.&rdquo;</span>
          </div>
        </div>

        {venue && (
          <div className="card">
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>Venue &amp; Accessibility</div>
            <h2 style={{ fontSize: 18, margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: 6 }}>
              <MapPin size={15} /> {venue.venue}
            </h2>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 8 }}>{venue.address}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>{venue.accessibility}</div>
            <span className="badge badge-warn">{venue.notice}</span>
          </div>
        )}
      </div>

      <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 12 }}>Stage Program</div>
      <div className="grid-cards">
        {sessions.slice(0, 6).map((s) => (
          <div key={s.id} className="card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                <span className="badge">{s.stage_name}</span>
                <span className="badge">{s.track}</span>
              </div>
              <div style={{ fontWeight: 600, fontSize: 15, lineHeight: 1.35 }}>{s.title}</div>
            </div>
            <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {new Date(s.starts_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}
              </span>
              <span className="btn" style={{ padding: '5px 10px', fontSize: 12 }}>Session details</span>
            </div>
          </div>
        ))}
      </div>
    </AppShell>
  );
}
