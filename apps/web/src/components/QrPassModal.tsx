'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ShieldCheck, X } from 'lucide-react';

export function QrPassModal({
  token,
  expiresAt,
  badgeCode,
  onClose,
}: {
  token: string;
  expiresAt: string;
  badgeCode?: string;
  onClose: () => void;
}) {
  const [svgDataUrl, setSvgDataUrl] = useState<string>('');

  useEffect(() => {
    void QRCode.toDataURL(token, {
      width: 240,
      margin: 2,
      color: { dark: '#05060A', light: '#FFFFFF' },
    }).then(setSvgDataUrl);
  }, [token]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(5, 6, 10, 0.82)',
        backdropFilter: 'blur(6px)',
        display: 'grid',
        placeItems: 'center',
        padding: 20,
      }}
    >
      <div className="card" style={{ maxWidth: 380, width: '100%', textAlign: 'center', borderColor: 'var(--border-strong)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <span className="badge badge-safe">
            <ShieldCheck size={12} /> Opaque QR Pass
          </span>
          <button className="btn btn-ghost" style={{ padding: 6 }} onClick={onClose} aria-label="Close QR">
            <X size={16} />
          </button>
        </div>

        <div
          style={{
            background: '#FFFFFF',
            borderRadius: 10,
            padding: 14,
            display: 'inline-block',
            marginBottom: 14,
          }}
        >
          {svgDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={svgDataUrl} alt="Volunteer Check-In QR" width={210} height={210} />
          ) : (
            <div style={{ width: 210, height: 210 }} />
          )}
        </div>

        {badgeCode && (
          <div className="mono" style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>
            {badgeCode}
          </div>
        )}
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>
          Zero PII encoded · Expires {new Date(expiresAt).toLocaleTimeString()}
        </div>

        <details style={{ textAlign: 'left', fontSize: 11, color: 'var(--text-muted)' }}>
          <summary style={{ cursor: 'pointer', marginBottom: 6 }}>Copy signed token for manual Lead test</summary>
          <code className="mono" style={{ wordBreak: 'break-all', display: 'block', background: 'var(--bg-canvas)', padding: 8, borderRadius: 6 }}>
            {token}
          </code>
        </details>
      </div>
    </div>
  );
}
