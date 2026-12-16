'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, QrCode, Search } from 'lucide-react';
import { AppShell } from '../../../components/AppShell';
import { ApiError, apiFetch } from '../../../lib/api';

interface RosterRow {
  assignment_id: string;
  assignment_status: string;
  full_name: string;
  badge_code: string | null;
  shift_title: string;
  area_name: string;
  starts_at: string;
}

export default function LeadAttendancePage() {
  const [qrToken, setQrToken] = useState('');
  const [roster, setRoster] = useState<RosterRow[]>([]);
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<{ type: 'safe' | 'danger'; text: string } | null>(null);

  async function loadRoster() {
    try {
      const res = await apiFetch<{ roster: RosterRow[] }>('/attendance/roster');
      setRoster(res.roster);
    } catch {
      // ignore if unauthenticated
    }
  }

  useEffect(() => {
    void loadRoster();
  }, []);

  async function submitCheckIn(method: 'QR' | 'MANUAL_LIST', assignmentId?: string) {
    setResult(null);
    try {
      const res = await apiFetch<{ assignmentId: string; status: string }>('/attendance/checkin', {
        method: 'POST',
        idempotent: true,
        body: JSON.stringify(
          method === 'QR' ? { method: 'QR', token: qrToken.trim() } : { method: 'MANUAL_LIST', assignmentId }
        ),
      });
      setResult({ type: 'safe', text: `Checked in (${res.assignmentId}) → ${res.status}` });
      setQrToken('');
      await loadRoster();
    } catch (err) {
      setResult({ type: 'danger', text: err instanceof ApiError ? err.detail : 'Check-in failed' });
    }
  }

  const filteredRoster = roster.filter((r) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (r.full_name || '').toLowerCase().includes(q) ||
      (r.badge_code || '').toLowerCase().includes(q) ||
      r.shift_title.toLowerCase().includes(q)
    );
  });

  return (
    <AppShell
      section="lead"
      title="Attendance & QR Check-In"
      subtitle="Verify short-lived signed QR tokens or check in volunteers directly from your scoped area roster."
    >
      {result && (
        <div className={`badge badge-${result.type}`} style={{ marginBottom: 16, padding: '8px 12px', textTransform: 'none' }}>
          {result.text}
        </div>
      )}

      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <QrCode size={16} color="#FF2E93" />
          <strong>Verify Signed Opaque QR Token</strong>
        </div>
        <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '0 0 10px' }}>
          Paste or scan the volunteer&apos;s 5-minute signed QR token (contains zero PII, single-use).
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input
            className="input mono"
            style={{ flex: 1, minWidth: 240 }}
            placeholder="eyJqdGkiOi..."
            value={qrToken}
            onChange={(e) => setQrToken(e.target.value)}
          />
          <button
            className="btn btn-primary"
            disabled={!qrToken.trim()}
            onClick={() => void submitCheckIn('QR')}
          >
            Verify & Check In
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="eyebrow">Area Shift Roster ({filteredRoster.length})</div>
        <div style={{ position: 'relative' }}>
          <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-muted)' }} />
          <input
            className="input"
            style={{ width: 240, paddingLeft: 30 }}
            placeholder="Search volunteer or badge..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div style={{ display: 'grid', gap: 8 }}>
        {filteredRoster.slice(0, 30).map((r) => (
          <div key={r.assignment_id} className="card" style={{ padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <strong>{r.full_name}</strong>
                {r.badge_code && <span className="mono badge">{r.badge_code}</span>}
                <span className={`badge ${r.assignment_status === 'CHECKED_IN' ? 'badge-safe' : 'badge-warn'}`}>
                  {r.assignment_status}
                </span>
              </div>
              <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                {r.shift_title} · {new Date(r.starts_at).toLocaleString()}
              </div>
            </div>
            {r.assignment_status !== 'CHECKED_IN' && (
              <button className="btn btn-primary" onClick={() => void submitCheckIn('MANUAL_LIST', r.assignment_id)}>
                <CheckCircle2 size={14} /> Check In
              </button>
            )}
          </div>
        ))}
      </div>
    </AppShell>
  );
}
