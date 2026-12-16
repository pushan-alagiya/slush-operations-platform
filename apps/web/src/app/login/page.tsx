'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { ApiError, DEMO_PERSONAS, loginDemoPersona } from '../../lib/api';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('vol.prod@demo.slush.internal');
  const [password, setPassword] = useState('SlushDemo2027!');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await loginDemoPersona(email, password);
      const match = DEMO_PERSONAS.find((p) => p.email === email);
      router.push(match?.home || '/volunteer');
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Sign in failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main style={{ maxWidth: 400, margin: '84px auto', padding: '0 20px' }}>
      <Link href="/" className="btn btn-ghost" style={{ paddingLeft: 0, marginBottom: 14 }}>
        <ArrowLeft size={14} /> Back
      </Link>

      <div className="card" style={{ padding: 24 }}>
        <span className="badge" style={{ marginBottom: 12 }}>Demo Credentials</span>
        <h1 style={{ fontSize: 22, margin: '0 0 6px' }}>Sign in to Slush</h1>
        <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: '0 0 18px' }}>
          Password for all seeded accounts: <code className="mono">SlushDemo2027!</code>
        </p>

        {error && (
          <div className="badge badge-danger" style={{ display: 'block', padding: 10, marginBottom: 14 }}>
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: 14 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 6 }}>Email</label>
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 6 }}>Password</label>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={loading}>
            {loading ? 'Signing in...' : 'Sign in'}
          </button>
        </form>
      </div>
    </main>
  );
}
