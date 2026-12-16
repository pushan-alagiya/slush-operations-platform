'use client';

import { useState } from 'react';
import { AppShell } from '../../../components/AppShell';
import { ApiError, apiFetch } from '../../../lib/api';

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  citations?: { title: string; version: number; collection: string }[];
  pendingAction?: {
    tool: string;
    endpoint: string;
    method: 'POST' | 'DELETE';
    body: Record<string, unknown>;
    idempotencyKey: string;
    summary: string;
  } | null;
}

const EXAMPLE_PROMPTS = [
  'When is my next shift and what lunch slots are safe?',
  'What is the Production Team Operational Manual rule for lunch breaks?',
  'Book lunch for me',
];

export default function VolunteerAssistantPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);

  async function sendPrompt(text: string, confirmed = false, pendingAction?: ChatMessage['pendingAction']) {
    if (!text.trim()) return;
    if (!confirmed) {
      setMessages((prev) => [...prev, { role: 'user', text }]);
      setInput('');
    }
    setLoading(true);
    try {
      const res = await apiFetch<{
        answer: string;
        profileType?: string;
        citations?: ChatMessage['citations'];
        requiresConfirmation?: boolean;
        pendingAction?: ChatMessage['pendingAction'];
      }>('/ai/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          confirmed,
          pendingAction: confirmed ? pendingAction : undefined,
        }),
      });
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: res.answer,
          citations: res.citations,
          pendingAction: res.requiresConfirmation ? res.pendingAction : null,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: err instanceof ApiError ? err.detail : 'Assistant request failed.' },
      ]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppShell section="volunteer" title="Role-Aware AI Assistant">
      <div className="card" style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <span className="badge" style={{ color: 'var(--accent-secondary)', marginRight: 8 }}>
            LANGGRAPH + PGVECTOR HYBRID RAG
          </span>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Retrieves only documents and schedule records within your authenticated role & team ACL.
          </span>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {EXAMPLE_PROMPTS.map((p) => (
          <button key={p} className="btn" style={{ fontSize: 12 }} onClick={() => void sendPrompt(p)}>
            {p}
          </button>
        ))}
      </div>

      <div className="card" style={{ minHeight: 300, display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 14 }}>
        {messages.length === 0 && (
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Ask about your shifts, shift-safe lunch slots, or approved team policies.
          </div>
        )}
        {messages.map((m, idx) => (
          <div
            key={idx}
            className={m.role === 'user' ? 'card-elevated' : 'card'}
            style={{
              alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
              maxWidth: '85%',
              borderColor: m.role === 'assistant' ? 'var(--accent-secondary)' : undefined,
            }}
          >
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 4 }}>
              {m.role === 'user' ? 'YOU' : 'SLUSH AI'}
            </div>
            <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.5 }}>{m.text}</div>
            {m.citations && m.citations.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                {m.citations.map((c, ci) => (
                  <span key={ci} className="badge">
                    {c.title} (v{c.version})
                  </span>
                ))}
              </div>
            )}
            {m.pendingAction && (
              <div className="card-elevated" style={{ marginTop: 10, borderColor: 'var(--accent-primary)' }}>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>
                  Confirm Action: {m.pendingAction.summary}
                </div>
                <button
                  className="btn btn-primary"
                  disabled={loading}
                  onClick={() => void sendPrompt('Confirm booking', true, m.pendingAction)}
                >
                  Confirm & Persist
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendPrompt(input);
        }}
        style={{ display: 'flex', gap: 8 }}
      >
        <input
          className="input"
          placeholder="Ask Slush AI..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button className="btn btn-primary" type="submit" disabled={loading}>
          {loading ? 'Thinking...' : 'Send'}
        </button>
      </form>
    </AppShell>
  );
}
