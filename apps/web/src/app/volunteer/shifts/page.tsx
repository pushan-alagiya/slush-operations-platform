'use client';

import { useEffect, useState } from 'react';
import { Clock, Download, MapPin, Search, X } from 'lucide-react';
import { AppShell } from '../../../components/AppShell';
import { API_BASE, ApiError, apiFetch, getToken } from '../../../lib/api';

interface ShiftItem {
  id: string;
  title: string;
  team_name: string;
  area_name: string;
  location_detail: string;
  starts_at: string;
  ends_at: string;
  booked_count: number;
  capacity: number;
  eligible: boolean;
  ineligibleReason: string | null;
}

interface AssignmentItem {
  assignment_id: string;
  shift_id: string;
  title: string;
  area_name: string;
  location_detail: string;
  starts_at: string;
  ends_at: string;
  assignment_status: string;
}

export default function VolunteerShiftsPage() {
  const [shifts, setShifts] = useState<ShiftItem[]>([]);
  const [mine, setMine] = useState<AssignmentItem[]>([]);
  const [search, setSearch] = useState('');
  const [teamFilter, setTeamFilter] = useState('ALL');
  const [selectedShift, setSelectedShift] = useState<ShiftItem | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'safe' | 'danger'; text: string } | null>(null);

  async function load() {
    const [availRes, mineRes] = await Promise.all([
      apiFetch<{ shifts: ShiftItem[] }>('/shifts/available'),
      apiFetch<{ assignments: AssignmentItem[] }>('/volunteers/me/shifts'),
    ]);
    setShifts(availRes.shifts);
    setMine(mineRes.assignments);
  }

  useEffect(() => {
    void load();
  }, []);

  async function book(shiftId: string) {
    setFeedback(null);
    try {
      await apiFetch(`/shifts/${shiftId}/book`, { method: 'POST', idempotent: true });
      setFeedback({ type: 'safe', text: 'Shift added to your schedule.' });
      setSelectedShift(null);
      await load();
    } catch (err) {
      setFeedback({ type: 'danger', text: err instanceof ApiError ? err.detail : 'Booking failed' });
    }
  }

  async function cancel(shiftId: string) {
    setFeedback(null);
    try {
      await apiFetch(`/shifts/${shiftId}/cancel`, {
        method: 'POST',
        idempotent: true,
        body: JSON.stringify({ reason: 'Volunteer cancelled in Operations Hub' }),
      });
      setFeedback({ type: 'safe', text: 'Shift cancelled.' });
      await load();
    } catch (err) {
      setFeedback({ type: 'danger', text: err instanceof ApiError ? err.detail : 'Cancellation failed' });
    }
  }

  async function joinWaitlist(shiftId: string) {
    setFeedback(null);
    try {
      const res = await apiFetch<{ position: number }>(`/shifts/${shiftId}/waitlist`, {
        method: 'POST',
        idempotent: true,
      });
      setFeedback({ type: 'safe', text: `Waitlist joined (position #${res.position}).` });
      setSelectedShift(null);
    } catch (err) {
      setFeedback({ type: 'danger', text: err instanceof ApiError ? err.detail : 'Waitlist failed' });
    }
  }

  async function requestSwap(assignmentId: string) {
    setFeedback(null);
    try {
      await apiFetch('/shift-swaps', {
        method: 'POST',
        idempotent: true,
        body: JSON.stringify({ assignmentId, reason: 'Schedule adjustment requested by volunteer' }),
      });
      setFeedback({ type: 'safe', text: 'Swap request sent to your Volunteer Lead.' });
    } catch (err) {
      setFeedback({ type: 'danger', text: err instanceof ApiError ? err.detail : 'Swap request failed' });
    }
  }

  async function downloadIcs() {
    const token = getToken();
    const res = await fetch(`${API_BASE}/volunteers/me/calendar.ics`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const text = await res.text();
    const blob = new Blob([text], { type: 'text/calendar' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'slush-volunteer-schedule.ics';
    a.click();
    URL.revokeObjectURL(url);
  }

  const teamNames = Array.from(new Set(shifts.map((s) => s.team_name))).sort();
  const filteredShifts = shifts.filter((s) => {
    if (teamFilter !== 'ALL' && s.team_name !== teamFilter) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return s.title.toLowerCase().includes(q) || s.area_name.toLowerCase().includes(q);
    }
    return true;
  });

  // Group shifts by day (matching Slush Meeting Tool day-column layout)
  const byDay = filteredShifts.reduce<Record<string, ShiftItem[]>>((acc, s) => {
    const label = new Date(s.starts_at).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      weekday: 'long',
    });
    (acc[label] ||= []).push(s);
    return acc;
  }, {});
  const dayEntries = Object.entries(byDay).slice(0, 3);

  const fmtTime = (iso: string) =>
    new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

  return (
    <AppShell
      section="volunteer"
      title="Shifts"
      subtitle="Select a shift time to inspect details or add it to your schedule."
      actions={
        <button className="btn" onClick={() => void downloadIcs()}>
          <Download size={14} /> Export .ics
        </button>
      }
    >
      {feedback && (
        <div className={`badge badge-${feedback.type}`} style={{ marginBottom: 16, padding: '8px 12px' }}>
          {feedback.text}
        </div>
      )}

      {/* Selected / Confirmed Schedule Chips */}
      {mine.length > 0 && (
        <div className="card" style={{ marginBottom: 22 }}>
          <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 12 }}>Your scheduled shifts</div>
          <div className="grid-cards">
            {mine.map((a) => (
              <div key={a.assignment_id} className="card-elevated">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontWeight: 500, fontSize: 13 }}>{a.title}</span>
                  <span className="slot-dot" />
                </div>
                <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
                  {new Date(a.starts_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, {fmtTime(a.starts_at)}–{fmtTime(a.ends_at)} · {a.location_detail}
                </div>
                {['BOOKED', 'CONFIRMED'].includes(a.assignment_status) && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn" style={{ flex: 1, padding: '6px 10px', fontSize: 12 }} onClick={() => void requestSwap(a.assignment_id)}>
                      Request swap
                    </button>
                    <button className="btn" style={{ flex: 1, padding: '6px 10px', fontSize: 12 }} onClick={() => void cancel(a.shift_id)}>
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ fontSize: 14, fontWeight: 500 }}>Select shift time</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-muted)' }} />
            <input
              className="input"
              style={{ width: 200, paddingLeft: 30 }}
              placeholder="Filter area..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select className="select" style={{ width: 160 }} value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)}>
            <option value="ALL">All teams</option>
            {teamNames.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
      </div>

      {/* Slush Day-Column Slot Grid */}
      <div className="card">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 20 }}>
          {dayEntries.map(([dayLabel, dayShifts]) => (
            <div key={dayLabel}>
              <div style={{ textAlign: 'center', fontSize: 13, fontWeight: 500, color: 'var(--text-secondary)', marginBottom: 12 }}>
                {dayLabel}
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                {dayShifts.slice(0, 8).map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setSelectedShift(s)}
                    className={`slot-row ${s.eligible ? 'slot-row-available' : 'slot-row-unavailable'}`}
                  >
                    <div>
                      <div className="mono" style={{ fontWeight: 500 }}>
                        {fmtTime(s.starts_at)}–{fmtTime(s.ends_at)}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {s.area_name}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {s.booked_count}/{s.capacity}
                      </span>
                      {s.eligible ? (
                        <span className="slot-dot" />
                      ) : (
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {s.ineligibleReason === 'Shift is full.' ? 'Full' : 'Locked'}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Slush-style Split Detail Modal */}
      {selectedShift && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            background: 'rgba(10, 10, 12, 0.78)',
            backdropFilter: 'blur(6px)',
            display: 'grid',
            placeItems: 'center',
            padding: 20,
          }}
        >
          <div
            className="card"
            style={{
              maxWidth: 640,
              width: '100%',
              padding: 0,
              overflow: 'hidden',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              borderColor: 'var(--border-strong)',
            }}
          >
            <div style={{ background: '#18181B', padding: 24, borderRight: '1px solid var(--border-hairline)' }}>
              <span className="badge" style={{ marginBottom: 14 }}>{selectedShift.team_name}</span>
              <h2 style={{ fontSize: 20, margin: '0 0 14px' }}>{selectedShift.title}</h2>
              <div style={{ display: 'grid', gap: 8, fontSize: 13, color: 'var(--text-secondary)', marginBottom: 20 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Clock size={14} /> <span className="mono">{fmtTime(selectedShift.starts_at)}–{fmtTime(selectedShift.ends_at)}</span>
                </span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <MapPin size={14} /> {selectedShift.location_detail}
                </span>
              </div>
              {selectedShift.ineligibleReason === 'Shift is full.' ? (
                <button className="btn btn-primary" style={{ width: '100%' }} onClick={() => void joinWaitlist(selectedShift.id)}>
                  Join FIFO Waitlist
                </button>
              ) : (
                <button className="btn btn-primary" style={{ width: '100%' }} disabled={!selectedShift.eligible} onClick={() => void book(selectedShift.id)}>
                  Add to Schedule
                </button>
              )}
            </div>

            <div style={{ padding: 24, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-secondary)' }}>Shift details</span>
                  <button className="btn btn-ghost" style={{ padding: 4 }} onClick={() => setSelectedShift(null)}><X size={16} /></button>
                </div>
                <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                  Operational area: <strong style={{ color: 'var(--text-primary)' }}>{selectedShift.area_name}</strong>.
                  Capacity: <span className="mono">{selectedShift.booked_count}/{selectedShift.capacity}</span> booked.
                </p>
                {selectedShift.ineligibleReason && (
                  <div className="badge badge-warn" style={{ marginTop: 8 }}>{selectedShift.ineligibleReason}</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
