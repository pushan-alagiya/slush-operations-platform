'use client';

import { useEffect, useState } from 'react';
import { AppShell } from '../../../components/AppShell';
import { apiFetch } from '../../../lib/api';

interface AnnouncementItem {
  id: string;
  channel_type: string;
  priority: string;
  requires_acknowledgement: boolean;
  title: string;
  body: string;
  published_at: string;
  acknowledged_at: string | null;
}

export default function VolunteerAnnouncementsPage() {
  const [items, setItems] = useState<AnnouncementItem[]>([]);

  async function load() {
    const res = await apiFetch<{ announcements: AnnouncementItem[] }>('/announcements');
    setItems(res.announcements);
  }

  useEffect(() => {
    void load();
  }, []);

  async function acknowledge(id: string) {
    await apiFetch(`/announcements/${id}/acknowledge`, { method: 'POST', idempotent: true });
    await load();
  }

  return (
    <AppShell section="volunteer" title="Announcements">
      <div style={{ display: 'grid', gap: 12 }}>
        {items.map((a) => (
          <div key={a.id} className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className={`badge ${a.priority === 'URGENT' ? 'badge-danger' : 'badge-warn'}`}>
                  {a.channel_type} · {a.priority}
                </span>
                <strong>{a.title}</strong>
              </div>
              {a.acknowledged_at ? (
                <span className="badge badge-safe">Acknowledged</span>
              ) : (
                <button className="btn btn-primary" onClick={() => void acknowledge(a.id)}>
                  Acknowledge
                </button>
              )}
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: '8px 0 4px' }}>{a.body}</p>
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              {new Date(a.published_at).toLocaleString()}
            </div>
          </div>
        ))}
      </div>
    </AppShell>
  );
}
