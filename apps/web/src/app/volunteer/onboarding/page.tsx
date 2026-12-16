'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, FileText, LockOpen, X } from 'lucide-react';
import { AppShell } from '../../../components/AppShell';
import { apiFetch } from '../../../lib/api';

interface Task {
  id: string;
  title: string;
  task_type: string;
  is_required: boolean;
  completion_status: string;
  document_title: string | null;
  current_version_id: string | null;
  version_number: number | null;
  content_markdown: string | null;
}

export default function VolunteerOnboardingPage() {
  const [data, setData] = useState<{ completionPercent: number; allRequiredComplete: boolean; tasks: Task[] } | null>(null);
  const [activeDocTask, setActiveDocTask] = useState<Task | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const res = await apiFetch<{ completionPercent: number; allRequiredComplete: boolean; tasks: Task[] }>(
      '/volunteers/me/onboarding'
    );
    setData(res);
  }

  useEffect(() => {
    void load();
  }, []);

  async function completeTask(task: Task) {
    await apiFetch(`/volunteers/me/onboarding/tasks/${task.id}/complete`, {
      method: 'POST',
      idempotent: true,
      body: JSON.stringify(
        task.current_version_id ? { acknowledgedDocumentVersionId: task.current_version_id } : {}
      ),
    });
    setActiveDocTask(null);
    setMsg(`Completed "${task.title}"`);
    await load();
  }

  return (
    <AppShell
      section="volunteer"
      title="Volunteer Onboarding"
      subtitle="Complete all required policy acknowledgements and orientation tasks to unlock shift booking."
    >
      {msg && <div className="badge badge-safe" style={{ marginBottom: 14, padding: '6px 12px' }}>{msg}</div>}

      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <LockOpen size={18} color={data?.allRequiredComplete ? '#10B981' : '#F59E0B'} />
            <div>
              <strong>{data?.allRequiredComplete ? 'Shift Booking Unlocked' : 'Mandatory Onboarding In Progress'}</strong>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Server-enforced gate prevents shift reservations until 100% of required items are acknowledged.
              </div>
            </div>
          </div>
          <span className="mono" style={{ fontSize: 24, fontWeight: 700 }}>{data?.completionPercent ?? 0}%</span>
        </div>
        <div className="progress-track">
          <div
            className="progress-fill"
            style={{
              width: `${data?.completionPercent ?? 0}%`,
              background: data?.allRequiredComplete ? 'var(--status-safe)' : 'var(--accent-primary)',
            }}
          />
        </div>
      </div>

      <div style={{ display: 'grid', gap: 10 }}>
        {data?.tasks.map((task) => {
          const done = task.completion_status === 'COMPLETED';
          return (
            <div key={task.id} className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
                  {done && <CheckCircle2 size={15} color="#10B981" />}
                  <strong>{task.title}</strong>
                  <span className={`badge ${done ? 'badge-safe' : 'badge-warn'}`}>
                    {done ? 'COMPLETED' : 'PENDING'}
                  </span>
                  {task.is_required && <span className="badge">REQUIRED</span>}
                </div>
                {task.document_title && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <FileText size={12} /> {task.document_title} · v{task.version_number}
                  </div>
                )}
              </div>
              {!done && (
                task.content_markdown ? (
                  <button className="btn btn-primary" onClick={() => setActiveDocTask(task)}>
                    Review & Acknowledge
                  </button>
                ) : (
                  <button className="btn btn-primary" onClick={() => void completeTask(task)}>
                    Mark Complete
                  </button>
                )
              )}
            </div>
          );
        })}
      </div>

      {/* Policy Document Slide-Over Modal */}
      {activeDocTask && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            background: 'rgba(5, 6, 10, 0.82)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            justifyContent: 'flex-end',
          }}
        >
          <div
            className="card"
            style={{
              width: '100%',
              maxWidth: 540,
              height: '100%',
              borderRadius: 0,
              borderLeft: '1px solid var(--border-strong)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ overflowY: 'auto' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <span className="badge badge-magenta">Version {activeDocTask.version_number}</span>
                <button className="btn btn-ghost" onClick={() => setActiveDocTask(null)}><X size={16} /></button>
              </div>
              <h2 style={{ fontSize: 20, margin: '0 0 12px' }}>{activeDocTask.document_title}</h2>
              <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.65 }}>
                {activeDocTask.content_markdown}
              </pre>
            </div>
            <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 14, display: 'flex', gap: 10 }}>
              <button className="btn btn-primary" style={{ flex: 1 }} onClick={() => void completeTask(activeDocTask)}>
                I Have Read & Acknowledge v{activeDocTask.version_number}
              </button>
              <button className="btn" onClick={() => setActiveDocTask(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
