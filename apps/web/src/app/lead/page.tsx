'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, QrCode } from 'lucide-react';
import { AppShell } from '../../components/AppShell';
import { apiFetch } from '../../lib/api';

interface OverviewResponse {
  scopedTeamId: string | null;
  shifts: { total_shifts: number; total_capacity: number; total_booked: number; coveragePercent: number };
  understaffedShifts: { id: string; title: string; area_name: string; booked_count: number; capacity: number }[];
  issues: { status: string; count: number }[];
}

interface SwapItem {
  id: string;
  requester_name: string;
  shift_title: string;
  area_name: string;
  reason: string;
  status: string;
}

export default function LeadOverviewPage() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [swaps, setSwaps] = useState<SwapItem[]>([]);
  const [issueTitle, setIssueTitle] = useState('');
  const [issueDesc, setIssueDesc] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const [res, swapRes] = await Promise.all([
      apiFetch<OverviewResponse>('/operations/overview'),
      apiFetch<{ swaps: SwapItem[] }>('/shift-swaps'),
    ]);
    setOverview(res);
    setSwaps(swapRes.swaps);
  }

  useEffect(() => {
    void load();
  }, []);

  async function reportIssue(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch('/operations/issues', {
      method: 'POST',
      idempotent: true,
      body: JSON.stringify({ severity: 'MEDIUM', title: issueTitle, description: issueDesc }),
    });
    setIssueTitle('');
    setIssueDesc('');
    setMsg('Operational issue reported.');
    await load();
  }

  async function reviewSwap(swapId: string, decision: 'APPROVED' | 'REJECTED') {
    await apiFetch(`/shift-swaps/${swapId}`, {
      method: 'PATCH',
      idempotent: true,
      body: JSON.stringify({ decision }),
    });
    setMsg(`Swap ${decision.toLowerCase()}.`);
    await load();
  }

  const pendingSwaps = swaps.filter((s) => s.status === 'PENDING').length;

  return (
    <AppShell
      section="lead"
      title="Volunteer Lead Command"
      subtitle="Monitor team shift coverage, approve swaps, check in volunteers, and escalate area issues."
      actions={
        <Link className="btn btn-primary" href="/lead/attendance">
          <QrCode size={15} /> Open Check-In Console
        </Link>
      }
    >
      {msg && <div className="badge badge-safe" style={{ marginBottom: 16, padding: '6px 12px', textTransform: 'none' }}>{msg}</div>}

      <div className="kpi-grid" style={{ marginBottom: 20 }}>
        <div className="card">
          <div className="eyebrow">Team Shift Coverage</div>
          <div className="mono" style={{ fontSize: 30, fontWeight: 700, margin: '6px 0' }}>
            {overview?.shifts.coveragePercent ?? 0}%
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${overview?.shifts.coveragePercent ?? 0}%`, background: 'var(--status-safe)' }} />
          </div>
        </div>

        <div className="card">
          <div className="eyebrow">Booked Positions</div>
          <div className="mono" style={{ fontSize: 30, fontWeight: 700, margin: '6px 0' }}>
            {overview?.shifts.total_booked ?? 0}
            <span style={{ fontSize: 15, color: 'var(--text-muted)' }}> / {overview?.shifts.total_capacity ?? 0}</span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Across {overview?.shifts.total_shifts ?? 0} team shifts</div>
        </div>

        <div className="card">
          <div className="eyebrow">Pending Swap Requests</div>
          <div className="mono" style={{ fontSize: 30, fontWeight: 700, margin: '6px 0', color: pendingSwaps > 0 ? 'var(--status-warn)' : 'var(--text-primary)' }}>
            {pendingSwaps}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Requires Lead decision</div>
        </div>
      </div>

      <div className="grid-cards" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="eyebrow" style={{ marginBottom: 12 }}>Shifts Needing Attention</div>
          <div style={{ display: 'grid', gap: 8 }}>
            {overview?.understaffedShifts.slice(0, 6).map((s) => (
              <div key={s.id} className="card-elevated" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ fontSize: 13 }}>{s.title}</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{s.area_name}</div>
                </div>
                <span className="mono badge badge-warn">{s.booked_count}/{s.capacity}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="eyebrow" style={{ marginBottom: 12 }}>Report Operational Issue</div>
          <form onSubmit={(e) => void reportIssue(e)} style={{ display: 'grid', gap: 10 }}>
            <input
              className="input"
              placeholder="Issue summary (e.g., Badge printer offline)"
              value={issueTitle}
              onChange={(e) => setIssueTitle(e.target.value)}
              required
            />
            <textarea
              className="textarea"
              rows={3}
              placeholder="Location & details..."
              value={issueDesc}
              onChange={(e) => setIssueDesc(e.target.value)}
              required
            />
            <button className="btn btn-primary" type="submit">
              <AlertCircle size={14} /> Submit Issue
            </button>
          </form>
        </div>
      </div>

      <div className="card">
        <div className="eyebrow" style={{ marginBottom: 12 }}>Shift Swap Queue</div>
        {swaps.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>No swap requests in your team scope.</div>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {swaps.slice(0, 8).map((sw) => (
              <div key={sw.id} className="card-elevated" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <strong style={{ fontSize: 13 }}>{sw.requester_name} · {sw.shift_title}</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{sw.area_name} · {sw.reason}</div>
                </div>
                {sw.status === 'PENDING' ? (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn btn-primary" onClick={() => void reviewSwap(sw.id, 'APPROVED')}>
                      <CheckCircle2 size={13} /> Approve
                    </button>
                    <button className="btn" onClick={() => void reviewSwap(sw.id, 'REJECTED')}>Reject</button>
                  </div>
                ) : (
                  <span className="badge">{sw.status}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}
