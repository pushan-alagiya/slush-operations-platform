'use client';

import { useEffect, useState } from 'react';
import { Download, Megaphone } from 'lucide-react';
import { AppShell } from '../../components/AppShell';
import { API_BASE, ApiError, apiFetch, getToken } from '../../lib/api';

interface StaffOverview {
  applicationFunnel: { status: string; count: number }[];
  shifts: { total_shifts: number; total_capacity: number; total_booked: number; coveragePercent: number };
  understaffedShifts: { id: string; title: string; team_name: string; booked_count: number; capacity: number }[];
  meals: { total_periods: number; total_capacity: number; total_reserved: number };
  issues: { status: string; count: number }[];
}

export default function StaffCommandPage() {
  const [overview, setOverview] = useState<StaffOverview | null>(null);
  const [catering, setCatering] = useState<{ aggregatedDietaryCounts: { diet_category: string; reserved_volunteers: number }[] } | null>(null);
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const ov = await apiFetch<StaffOverview>('/operations/overview');
    setOverview(ov);
    try {
      const cat = await apiFetch<{ aggregatedDietaryCounts: { diet_category: string; reserved_volunteers: number }[] }>(
        '/meals/catering-summary'
      );
      setCatering(cat);
    } catch {
      // Team Leads / Auditors may not have Staff catering scope
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function publishBroadcast(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/announcements', {
        method: 'POST',
        idempotent: true,
        body: JSON.stringify({
          channelType: 'GLOBAL',
          priority: 'HIGH',
          requiresAcknowledgement: true,
          title: annTitle,
          body: annBody,
        }),
      });
      setAnnTitle('');
      setAnnBody('');
      setMsg('Global announcement published.');
    } catch (err) {
      setMsg(err instanceof ApiError ? err.detail : 'Publish failed');
    }
  }

  async function exportCateringCsv() {
    const token = getToken();
    const res = await fetch(`${API_BASE}/meals/catering-export`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const text = await res.text();
    const blob = new Blob([text], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'slush-catering-summary.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <AppShell
      section="staff"
      title="Staff Operations Command"
      subtitle="Cross-team staffing readiness, catering demand, and event-wide operational broadcasts."
    >
      {msg && <div className="badge badge-safe" style={{ marginBottom: 14, padding: '6px 12px', textTransform: 'none' }}>{msg}</div>}

      <div className="kpi-grid" style={{ marginBottom: 20 }}>
        <div className="card">
          <div className="eyebrow">Overall Shift Coverage</div>
          <div className="mono" style={{ fontSize: 30, fontWeight: 700, margin: '6px 0' }}>
            {overview?.shifts.coveragePercent ?? 0}%
          </div>
          <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {overview?.shifts.total_booked ?? 0} / {overview?.shifts.total_capacity ?? 0} across {overview?.shifts.total_shifts ?? 0} shifts
          </div>
        </div>

        <div className="card">
          <div className="eyebrow">Meal Demand</div>
          <div className="mono" style={{ fontSize: 30, fontWeight: 700, margin: '6px 0' }}>
            {overview?.meals.total_reserved ?? 0}
          </div>
          <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            / {overview?.meals.total_capacity ?? 0} total meal seats
          </div>
        </div>

        <div className="card">
          <div className="eyebrow">Volunteer Funnel</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
            {overview?.applicationFunnel.map((f) => (
              <span key={f.status} className="badge mono">{f.status}: {f.count}</span>
            ))}
          </div>
        </div>
      </div>

      <div className="grid-cards">
        <div className="card">
          <div className="eyebrow" style={{ marginBottom: 12 }}>Understaffed Shifts</div>
          <div style={{ display: 'grid', gap: 8 }}>
            {overview?.understaffedShifts.slice(0, 6).map((s) => (
              <div key={s.id} className="card-elevated" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ fontSize: 13 }}>{s.title}</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{s.team_name}</div>
                </div>
                <span className="mono badge badge-warn">{s.booked_count}/{s.capacity}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="eyebrow" style={{ marginBottom: 12 }}>Broadcast Global Notice</div>
          <form onSubmit={(e) => void publishBroadcast(e)} style={{ display: 'grid', gap: 10 }}>
            <input className="input" placeholder="Title" value={annTitle} onChange={(e) => setAnnTitle(e.target.value)} required />
            <textarea className="textarea" rows={3} placeholder="Operational message..." value={annBody} onChange={(e) => setAnnBody(e.target.value)} required />
            <button className="btn btn-primary" type="submit">
              <Megaphone size={14} /> Publish Global Notice
            </button>
          </form>

          {catering && (
            <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--border-hairline)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div className="eyebrow">Aggregated Dietary Counts</div>
                <button className="btn" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => void exportCateringCsv()}>
                  <Download size={12} /> Export CSV
                </button>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {catering.aggregatedDietaryCounts.map((d) => (
                  <span key={d.diet_category} className="badge mono">
                    {d.diet_category}: {d.reserved_volunteers}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
