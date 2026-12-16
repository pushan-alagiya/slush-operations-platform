'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Bot, Clock, MapPin, QrCode, Utensils } from 'lucide-react';
import { AppShell } from '../../components/AppShell';
import { QrPassModal } from '../../components/QrPassModal';
import { apiFetch } from '../../lib/api';

interface VolunteerHomeState {
  profile: { full_name: string; badge_code: string; team_name: string; application_status: string } | null;
  onboarding: { completionPercent: number; allRequiredComplete: boolean } | null;
  nextShift: { title: string; location_detail: string; starts_at: string; ends_at: string; lead_name: string } | null;
  nextMeal: { meal_type: string; location_name: string; starts_at: string; ends_at: string } | null;
  urgentAnnouncement: { id: string; title: string; body: string; acknowledged_at: string | null } | null;
}

export default function VolunteerHomePage() {
  const [state, setState] = useState<VolunteerHomeState | null>(null);
  const [qr, setQr] = useState<{ token: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const [prof, onb, shifts, meals, anns] = await Promise.all([
        apiFetch<{ profile: VolunteerHomeState['profile'] }>('/volunteers/me'),
        apiFetch<VolunteerHomeState['onboarding']>('/volunteers/me/onboarding'),
        apiFetch<{ assignments: VolunteerHomeState['nextShift'][] }>('/volunteers/me/shifts'),
        apiFetch<{ reservations: VolunteerHomeState['nextMeal'][] }>('/volunteers/me/meals'),
        apiFetch<{ announcements: VolunteerHomeState['urgentAnnouncement'][] }>('/announcements'),
      ]);
      setState({
        profile: prof.profile,
        onboarding: onb,
        nextShift: shifts.assignments[0] ?? null,
        nextMeal: meals.reservations[0] ?? null,
        urgentAnnouncement: anns.announcements.find((a) => a && !a.acknowledged_at) ?? null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Please sign in first.');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function showQrPass() {
    const res = await apiFetch<{ token: string; expiresAt: string }>('/volunteers/me/checkin-qr');
    setQr(res);
  }

  async function acknowledgeNotice(id: string) {
    await apiFetch(`/announcements/${id}/acknowledge`, { method: 'POST', idempotent: true });
    await load();
  }

  return (
    <AppShell
      section="volunteer"
      title={state?.profile ? `${state.profile.full_name}` : 'Volunteer Home'}
      subtitle={
        state?.profile
          ? `${state.profile.team_name} · ${state.profile.badge_code}`
          : 'Your schedule, meals, and onboarding'
      }
      actions={
        <>
          <button className="btn btn-primary" onClick={() => void showQrPass()}>
            <QrCode size={15} /> Check-In QR
          </button>
          <Link className="btn" href="/volunteer/assistant">
            <Bot size={15} /> Assistant
          </Link>
        </>
      }
    >
      {error && (
        <div className="card" style={{ borderColor: 'var(--status-danger)', marginBottom: 16 }}>
          {error} — <Link href="/login" style={{ color: '#fff' }}>Sign in</Link>
        </div>
      )}

      {state?.urgentAnnouncement && (
        <div
          className="card"
          style={{
            marginBottom: 18,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 16,
            flexWrap: 'wrap',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div>
            <span className="badge badge-warn" style={{ marginBottom: 6 }}>Notice</span>
            <div style={{ fontWeight: 600, fontSize: 14 }}>{state.urgentAnnouncement.title}</div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 3 }}>
              {state.urgentAnnouncement.body}
            </div>
          </div>
          <button className="btn" onClick={() => void acknowledgeNotice(state.urgentAnnouncement!.id)}>
            Acknowledge
          </button>
        </div>
      )}

      {/* Slush-style Split Hero Card */}
      <div className="card-hero" style={{ marginBottom: 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <span className="badge badge-safe" style={{ marginBottom: 10 }}>
              <span className="slot-dot" /> Next Shift
            </span>
            {state?.nextShift ? (
              <>
                <h2 style={{ fontSize: 22, margin: '4px 0 10px' }}>{state.nextShift.title}</h2>
                <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', color: 'var(--text-secondary)', fontSize: 13 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Clock size={14} />
                    <span className="mono">{new Date(state.nextShift.starts_at).toLocaleString()}</span>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <MapPin size={14} />
                    {state.nextShift.location_detail}
                  </span>
                </div>
                {state.nextShift.lead_name && (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
                    Lead: {state.nextShift.lead_name}
                  </div>
                )}
              </>
            ) : (
              <div>
                <h2 style={{ fontSize: 20, margin: '4px 0 6px' }}>No upcoming shifts</h2>
                <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: 0 }}>
                  Select an open shift slot for your team.
                </p>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {state?.nextShift ? (
              <>
                <button className="btn btn-primary" onClick={() => void showQrPass()}>
                  Show QR Pass
                </button>
                <Link className="btn" href="/volunteer/shifts">
                  View schedule
                </Link>
              </>
            ) : (
              <Link className="btn btn-primary" href="/volunteer/shifts">
                Browse shifts
              </Link>
            )}
          </div>
        </div>
      </div>

      <div className="grid-cards">
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 500 }}>Onboarding</span>
            <span className={`badge ${state?.onboarding?.allRequiredComplete ? 'badge-safe' : 'badge-warn'}`}>
              {state?.onboarding?.allRequiredComplete ? 'Unlocked' : 'Incomplete'}
            </span>
          </div>
          <div className="mono" style={{ fontSize: 26, fontWeight: 600, marginBottom: 10 }}>
            {state?.onboarding?.completionPercent ?? 0}%
          </div>
          <div className="progress-track" style={{ marginBottom: 16 }}>
            <div
              className="progress-fill"
              style={{
                width: `${state?.onboarding?.completionPercent ?? 0}%`,
                background: state?.onboarding?.allRequiredComplete ? 'var(--slush-green)' : 'var(--status-warn)',
              }}
            />
          </div>
          <Link className="btn" style={{ width: '100%' }} href="/volunteer/onboarding">
            View checklist
          </Link>
        </div>

        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 500 }}>Meal Reservation</span>
            {state?.nextMeal && <span className="badge badge-safe">Confirmed</span>}
          </div>
          {state?.nextMeal ? (
            <>
              <div style={{ fontSize: 20, fontWeight: 600, marginBottom: 4 }}>{state.nextMeal.meal_type}</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 4 }}>
                {state.nextMeal.location_name}
              </div>
              <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 16 }}>
                {new Date(state.nextMeal.starts_at).toLocaleString()}
              </div>
            </>
          ) : (
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: '8px 0 18px' }}>
              No meal slot reserved yet.
            </p>
          )}
          <Link className="btn" style={{ width: '100%' }} href="/volunteer/meals">
            <Utensils size={14} /> Select meal slot
          </Link>
        </div>
      </div>

      {qr && (
        <QrPassModal
          token={qr.token}
          expiresAt={qr.expiresAt}
          badgeCode={state?.profile?.badge_code}
          onClose={() => setQr(null)}
        />
      )}
    </AppShell>
  );
}
