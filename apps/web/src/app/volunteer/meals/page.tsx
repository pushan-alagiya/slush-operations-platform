'use client';

import { useEffect, useState } from 'react';
import { AppShell } from '../../../components/AppShell';
import { ApiError, apiFetch } from '../../../lib/api';

interface MealSlot {
  id: string;
  meal_type: 'LUNCH' | 'DINNER';
  location_name: string;
  service_date: string;
  starts_at: string;
  ends_at: string;
  remainingCapacity: number;
  capacity: number;
  coverageStatus: 'SAFE' | 'BLOCKED_COVERAGE' | 'FULL' | 'ALREADY_BOOKED_TYPE';
}

export default function VolunteerMealsPage() {
  const [slots, setSlots] = useState<MealSlot[]>([]);
  const [mine, setMine] = useState<{ reservation_id: string; meal_type: string; location_name: string; starts_at: string; status: string }[]>([]);
  const [mealTab, setMealTab] = useState<'LUNCH' | 'DINNER'>('LUNCH');
  const [dietCategory, setDietCategory] = useState('STANDARD');
  const [feedback, setFeedback] = useState<{ type: 'safe' | 'danger'; text: string; alts?: ApiError['alternatives'] } | null>(null);

  async function load() {
    const [avail, my] = await Promise.all([
      apiFetch<{ slots: MealSlot[] }>('/meals/available'),
      apiFetch<{
        reservations: { reservation_id: string; meal_type: string; location_name: string; starts_at: string; status: string }[];
        dietaryPreferences: { diet_category: string };
      }>('/volunteers/me/meals'),
    ]);
    setSlots(avail.slots);
    setMine(my.reservations);
    setDietCategory(my.dietaryPreferences?.diet_category || 'STANDARD');
  }

  useEffect(() => {
    void load();
  }, []);

  async function reserve(mealPeriodId: string) {
    setFeedback(null);
    try {
      await apiFetch('/meals/reservations', {
        method: 'POST',
        idempotent: true,
        body: JSON.stringify({ mealPeriodId }),
      });
      setFeedback({ type: 'safe', text: 'Meal slot reserved.' });
      await load();
    } catch (err) {
      if (err instanceof ApiError) {
        setFeedback({ type: 'danger', text: err.detail, alts: err.alternatives });
      }
    }
  }

  async function saveDietary() {
    await apiFetch('/volunteers/me/dietary', {
      method: 'PUT',
      idempotent: true,
      body: JSON.stringify({ dietCategory, allergies: [] }),
    });
    setFeedback({ type: 'safe', text: 'Dietary preference saved privately for Catering Staff.' });
  }

  const filteredSlots = slots.filter((s) => s.meal_type === mealTab);
  const byDay = filteredSlots.reduce<Record<string, MealSlot[]>>((acc, s) => {
    const label = new Date(s.starts_at).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      weekday: 'long',
    });
    (acc[label] ||= []).push(s);
    return acc;
  }, {});
  const fmtTime = (iso: string) =>
    new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

  return (
    <AppShell
      section="volunteer"
      title="Meals"
      subtitle="Select a lunch or dinner window that keeps your shift post above minimum staffing."
    >
      {feedback && (
        <div className="card" style={{ borderColor: `var(--status-${feedback.type})`, marginBottom: 16 }}>
          <div style={{ fontSize: 13 }}>{feedback.text}</div>
          {feedback.alts && feedback.alts.length > 0 && (
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              {feedback.alts.map((alt) => (
                <button key={alt.mealPeriodId} className="btn btn-primary" onClick={() => void reserve(alt.mealPeriodId)}>
                  Book {fmtTime(alt.startsAt)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Slush-style Option / Preference Row */}
      <div className="card" style={{ marginBottom: 20, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <strong style={{ fontSize: 14 }}>Dietary preference</strong>
            <span className="badge">Private · Catering only</span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3 }}>
            Hidden from Volunteer Leads; aggregated counts only for Catering Staff.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <select className="select" style={{ width: 170 }} value={dietCategory} onChange={(e) => setDietCategory(e.target.value)}>
            {['STANDARD', 'VEGETARIAN', 'VEGAN', 'GLUTEN_FREE', 'LACTOSE_FREE', 'HALAL', 'KOSHER'].map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <button className="btn" onClick={() => void saveDietary()}>Save</button>
        </div>
      </div>

      {mine.length > 0 && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 20 }}>
          {mine.map((r) => (
            <div key={r.reservation_id} className="slot-row slot-row-available" style={{ width: 'auto', minWidth: 220 }}>
              <div>
                <div className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                  {r.meal_type} · {new Date(r.starts_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, {fmtTime(r.starts_at)}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{r.location_name}</div>
              </div>
              <span className="slot-dot" />
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 500 }}>Select meal time</div>
        <div style={{ display: 'flex', gap: 6 }}>
          {(['LUNCH', 'DINNER'] as const).map((tab) => (
            <button key={tab} className={`btn ${mealTab === tab ? 'btn-primary' : ''}`} onClick={() => setMealTab(tab)}>
              {tab === 'LUNCH' ? 'Lunch' : 'Dinner'}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 20 }}>
          {Object.entries(byDay).map(([dayLabel, daySlots]) => (
            <div key={dayLabel}>
              <div style={{ textAlign: 'center', fontSize: 13, fontWeight: 500, color: 'var(--text-secondary)', marginBottom: 12 }}>
                {dayLabel}
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                {daySlots.map((s) => {
                  const safe = s.coverageStatus === 'SAFE';
                  return (
                    <button
                      key={s.id}
                      disabled={!safe}
                      onClick={() => void reserve(s.id)}
                      className={`slot-row ${safe ? 'slot-row-available' : 'slot-row-unavailable'}`}
                    >
                      <div>
                        <div className="mono" style={{ fontWeight: 500 }}>
                          {fmtTime(s.starts_at)}–{fmtTime(s.ends_at)}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {s.location_name}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 11, color: safe ? 'var(--text-secondary)' : 'var(--text-muted)' }}>
                          {safe ? `${s.remainingCapacity} left` : s.coverageStatus === 'BLOCKED_COVERAGE' ? 'Coverage lock' : s.coverageStatus}
                        </span>
                        {safe && <span className="slot-dot" />}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
