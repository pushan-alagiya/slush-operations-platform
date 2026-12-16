'use client';

import { useEffect, useState } from 'react';
import { AppShell } from '../../components/AppShell';
import { ApiError, apiFetch } from '../../lib/api';

interface TeamOption {
  id: string;
  name: string;
}

interface ApplicationRecord {
  id: string;
  status: string;
  assigned_team_id: string | null;
  submitted_at: string | null;
}

export default function ApplyPage() {
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [existing, setExisting] = useState<ApplicationRecord | null>(null);
  const [history, setHistory] = useState<{ from_status: string | null; to_status: string; reason: string | null; created_at: string }[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState('');
  const [preferredRole, setPreferredRole] = useState('Information Desk');
  const [skillsText, setSkillsText] = useState('English, Customer Service');
  const [experienceSummary, setExperienceSummary] = useState('');
  const [availabilityNotes, setAvailabilityNotes] = useState('Available all event days');
  const [emergencyName, setEmergencyName] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [consentGranted, setConsentGranted] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'safe' | 'danger'; text: string } | null>(null);

  async function load() {
    try {
      const [tRes, aRes] = await Promise.all([
        apiFetch<{ teams: TeamOption[] }>('/teams'),
        apiFetch<{ application: ApplicationRecord | null; history: typeof history }>('/volunteers/applications/me'),
      ]);
      setTeams(tRes.teams);
      if (tRes.teams[0] && !selectedTeamId) setSelectedTeamId(tRes.teams[0].id);
      setExisting(aRes.application);
      setHistory(aRes.history || []);
    } catch {
      // User not signed in yet
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function submit(action: 'SAVE_DRAFT' | 'SUBMIT') {
    setFeedback(null);
    try {
      const res = await apiFetch<{ applicationId: string; status: string }>('/volunteers/applications', {
        method: 'POST',
        idempotent: true,
        body: JSON.stringify({
          preferredTeamIds: selectedTeamId ? [selectedTeamId] : [],
          preferredRoles: [preferredRole],
          skills: skillsText.split(',').map((s) => s.trim()).filter(Boolean),
          experienceSummary: experienceSummary || undefined,
          availabilityNotes: availabilityNotes || undefined,
          emergencyContactName: emergencyName || undefined,
          emergencyContactPhone: emergencyPhone || undefined,
          consentGranted,
          action,
        }),
      });
      setFeedback({ type: 'safe', text: `Application ${res.status} (${res.applicationId}).` });
      await load();
    } catch (err) {
      setFeedback({ type: 'danger', text: err instanceof ApiError ? err.detail : 'Sign in first to apply.' });
    }
  }

  return (
    <AppShell section="volunteer" title="Volunteer Application">
      {feedback && (
        <div className={`badge badge-${feedback.type}`} style={{ marginBottom: 16, padding: '8px 12px' }}>
          {feedback.text}
        </div>
      )}

      {existing && (
        <div className="card" style={{ marginBottom: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>Current Application Status</strong>
            <span className="badge badge-safe">{existing.status}</span>
          </div>
          {history.length > 0 && (
            <div style={{ marginTop: 10, display: 'grid', gap: 4 }}>
              {history.map((h, i) => (
                <div key={i} className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {new Date(h.created_at).toLocaleString()} · {h.from_status || 'NEW'} → {h.to_status} {h.reason ? `(${h.reason})` : ''}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="card" style={{ maxWidth: 680 }}>
        <div style={{ display: 'grid', gap: 14 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
              Preferred Team
            </label>
            <select className="select" value={selectedTeamId} onChange={(e) => setSelectedTeamId(e.target.value)}>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
              Preferred Role
            </label>
            <input className="input" value={preferredRole} onChange={(e) => setPreferredRole(e.target.value)} />
          </div>

          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
              Skills & Languages (comma-separated)
            </label>
            <input className="input" value={skillsText} onChange={(e) => setSkillsText(e.target.value)} />
          </div>

          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
              Experience Summary
            </label>
            <textarea className="textarea" rows={3} value={experienceSummary} onChange={(e) => setExperienceSummary(e.target.value)} />
          </div>

          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
              General Availability
            </label>
            <input className="input" value={availabilityNotes} onChange={(e) => setAvailabilityNotes(e.target.value)} />
          </div>

          <div className="card-elevated">
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              Optional Emergency Contact (Restricted Access)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <input className="input" placeholder="Contact name" value={emergencyName} onChange={(e) => setEmergencyName(e.target.value)} />
              <input className="input" placeholder="Contact phone" value={emergencyPhone} onChange={(e) => setEmergencyPhone(e.target.value)} />
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={consentGranted} onChange={(e) => setConsentGranted(e.target.checked)} />
            I acknowledge the Slush Volunteer Privacy Notice (GDPR consent required to submit).
          </label>

          <div style={{ display: 'flex', gap: 10 }}>
            <button className="btn" onClick={() => void submit('SAVE_DRAFT')}>Save Draft</button>
            <button className="btn btn-primary" onClick={() => void submit('SUBMIT')}>Submit Application</button>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
