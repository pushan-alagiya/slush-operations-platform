'use client';

import { useEffect, useState } from 'react';
import { AppShell } from '../../../components/AppShell';
import { ApiError, apiFetch } from '../../../lib/api';

interface AppRow {
  id: string;
  full_name: string;
  email: string;
  status: string;
  preferred_team_ids: string[];
  preferred_roles: string[];
  assigned_team_name: string | null;
}

interface TeamOption {
  id: string;
  name: string;
}

export default function StaffApplicationsPage() {
  const [items, setItems] = useState<AppRow[]>([]);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [statusFilter, setStatusFilter] = useState('SUBMITTED');
  const [assignTeamMap, setAssignTeamMap] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ type: 'safe' | 'danger'; text: string } | null>(null);

  async function load(filter = statusFilter) {
    try {
      const [appsRes, teamsRes] = await Promise.all([
        apiFetch<{ items: AppRow[] }>(`/volunteers/applications${filter ? `?status=${filter}` : ''}`),
        apiFetch<{ teams: TeamOption[] }>('/teams'),
      ]);
      setItems(appsRes.items);
      setTeams(teamsRes.teams);
    } catch (err) {
      setMsg({ type: 'danger', text: err instanceof ApiError ? err.detail : 'Requires Team Lead or Staff role' });
    }
  }

  useEffect(() => {
    void load(statusFilter);
  }, [statusFilter]);

  async function transition(app: AppRow, status: 'UNDER_REVIEW' | 'ACCEPTED' | 'WAITLISTED' | 'REJECTED') {
    setMsg(null);
    try {
      const assignedTeamId = assignTeamMap[app.id] || app.preferred_team_ids?.[0] || teams[0]?.id;
      await apiFetch(`/volunteers/applications/${app.id}/status`, {
        method: 'PATCH',
        idempotent: true,
        body: JSON.stringify(
          status === 'ACCEPTED'
            ? { status, assignedTeamId, reason: 'Reviewed in Operations Hub' }
            : { status, reason: 'Reviewed in Operations Hub' }
        ),
      });
      setMsg({ type: 'safe', text: `Updated ${app.full_name} → ${status}` });
      await load(statusFilter);
    } catch (err) {
      setMsg({ type: 'danger', text: err instanceof ApiError ? err.detail : 'Transition failed' });
    }
  }

  return (
    <AppShell section="staff" title="Volunteer Applications Review">
      {msg && (
        <div className={`badge badge-${msg.type}`} style={{ marginBottom: 14, padding: '8px 12px' }}>
          {msg.text}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {['SUBMITTED', 'UNDER_REVIEW', 'WAITLISTED', 'ACCEPTED', 'ONBOARDED', ''].map((st) => (
          <button
            key={st || 'ALL'}
            className={`btn ${statusFilter === st ? 'btn-primary' : ''}`}
            onClick={() => setStatusFilter(st)}
          >
            {st || 'ALL'}
          </button>
        ))}
      </div>

      <div style={{ display: 'grid', gap: 10 }}>
        {items.map((a) => (
          <div key={a.id} className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <strong>{a.full_name}</strong>
                <span className="badge">{a.status}</span>
                {a.assigned_team_name && <span className="badge badge-safe">{a.assigned_team_name}</span>}
              </div>
              <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                {a.email} · Roles: {(a.preferred_roles || []).join(', ')}
              </div>
            </div>

            {['SUBMITTED', 'UNDER_REVIEW', 'WAITLISTED'].includes(a.status) && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <select
                  className="select"
                  style={{ width: 160 }}
                  value={assignTeamMap[a.id] || a.preferred_team_ids?.[0] || teams[0]?.id || ''}
                  onChange={(e) => setAssignTeamMap((m) => ({ ...m, [a.id]: e.target.value }))}
                >
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
                {a.status === 'SUBMITTED' && (
                  <button className="btn" onClick={() => void transition(a, 'UNDER_REVIEW')}>Review</button>
                )}
                <button className="btn btn-primary" onClick={() => void transition(a, 'ACCEPTED')}>Accept</button>
                <button className="btn" onClick={() => void transition(a, 'WAITLISTED')}>Waitlist</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </AppShell>
  );
}
