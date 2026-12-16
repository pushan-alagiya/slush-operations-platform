'use client';

import { useEffect, useState } from 'react';
import { AppShell } from '../../../components/AppShell';
import { ApiError, apiFetch } from '../../../lib/api';

interface VolunteerEventItem {
  id: string;
  title: string;
  category: string;
  location: string;
  starts_at: string;
  remainingCapacity: number;
  capacity: number;
  is_registered: boolean;
}

export default function VolunteerEventsPage() {
  const [events, setEvents] = useState<VolunteerEventItem[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const res = await apiFetch<{ events: VolunteerEventItem[] }>('/events');
    setEvents(res.events);
  }

  useEffect(() => {
    void load();
  }, []);

  async function register(id: string) {
    try {
      await apiFetch(`/events/${id}/register`, { method: 'POST', idempotent: true });
      setMsg('Registered for volunteer event.');
      await load();
    } catch (err) {
      setMsg(err instanceof ApiError ? err.detail : 'Registration failed');
    }
  }

  return (
    <AppShell section="volunteer" title="Volunteer Events & Community">
      {msg && <div className="badge badge-safe" style={{ marginBottom: 14, padding: '6px 12px' }}>{msg}</div>}
      <div className="grid-cards">
        {events.map((ev) => (
          <div key={ev.id} className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <span className="badge">{ev.category}</span>
              <span className="mono badge">{ev.remainingCapacity} / {ev.capacity} left</span>
            </div>
            <h3 style={{ margin: '8px 0 6px', fontSize: 16 }}>{ev.title}</h3>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>
              {ev.location} · {new Date(ev.starts_at).toLocaleString()}
            </div>
            {ev.is_registered ? (
              <span className="badge badge-safe">REGISTERED</span>
            ) : (
              <button className="btn btn-primary" disabled={ev.remainingCapacity <= 0} onClick={() => void register(ev.id)}>
                RSVP
              </button>
            )}
          </div>
        ))}
      </div>
    </AppShell>
  );
}
