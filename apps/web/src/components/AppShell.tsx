'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Bell,
  Bot,
  CalendarDays,
  CheckSquare,
  ClipboardList,
  Compass,
  FileText,
  Home,
  LayoutDashboard,
  LogOut,
  QrCode,
  Shield,
  Users,
  Utensils,
} from 'lucide-react';
import { clearToken, DEMO_PERSONAS, loginDemoPersona } from '../lib/api';

interface NavItem {
  href: string;
  label: string;
  icon: React.ReactNode;
}

const NAV_BY_ROLE: Record<'volunteer' | 'lead' | 'staff' | 'attendee', NavItem[]> = {
  volunteer: [
    { href: '/volunteer', label: 'Home', icon: <Home size={15} /> },
    { href: '/volunteer/onboarding', label: 'Onboarding', icon: <CheckSquare size={15} /> },
    { href: '/volunteer/shifts', label: 'Shifts', icon: <CalendarDays size={15} /> },
    { href: '/volunteer/meals', label: 'Meals', icon: <Utensils size={15} /> },
    { href: '/volunteer/events', label: 'Events', icon: <Users size={15} /> },
    { href: '/volunteer/announcements', label: 'Notices', icon: <Bell size={15} /> },
    { href: '/volunteer/assistant', label: 'Assistant', icon: <Bot size={15} /> },
    { href: '/mcp', label: 'MCP Studio', icon: <Compass size={15} /> },
    { href: '/apply', label: 'Application', icon: <FileText size={15} /> },
  ],
  lead: [
    { href: '/lead', label: 'Overview', icon: <LayoutDashboard size={15} /> },
    { href: '/lead/attendance', label: 'Check-In', icon: <QrCode size={15} /> },
    { href: '/volunteer/announcements', label: 'Notices', icon: <Bell size={15} /> },
    { href: '/volunteer/assistant', label: 'Assistant', icon: <Bot size={15} /> },
  ],
  staff: [
    { href: '/staff', label: 'Operations', icon: <Shield size={15} /> },
    { href: '/staff/applications', label: 'Applications', icon: <ClipboardList size={15} /> },
    { href: '/lead/attendance', label: 'Check-In', icon: <QrCode size={15} /> },
    { href: '/attendee', label: 'Attendee & MCP', icon: <Compass size={15} /> },
  ],
  attendee: [
    { href: '/attendee', label: 'Program & MCP', icon: <Compass size={15} /> },
    { href: '/mcp', label: 'MCP Studio', icon: <Bot size={15} /> },
    { href: '/apply', label: 'Apply as Volunteer', icon: <FileText size={15} /> },
  ],
};

export function AppShell({
  section,
  title,
  subtitle,
  actions,
  children,
}: {
  section: 'volunteer' | 'lead' | 'staff' | 'attendee';
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const nav = NAV_BY_ROLE[section];

  async function handleQuickSwitch(email: string) {
    const persona = DEMO_PERSONAS.find((p) => p.email === email);
    await loginDemoPersona(email);
    router.push(persona?.home || '/volunteer');
    router.refresh();
  }

  return (
    <div className="app-layout">
      <aside className="app-sidebar">
        <div>
          <Link href="/" style={{ textDecoration: 'none', color: 'inherit', display: 'block', padding: '0 8px 20px' }}>
            <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.02em' }}>Slush Operations</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>Messukeskus · Demo</div>
          </Link>

          <nav style={{ display: 'grid', gap: 2 }}>
            {nav.map((item) => {
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '9px 10px',
                    borderRadius: 8,
                    fontSize: 13,
                    fontWeight: active ? 600 : 400,
                    textDecoration: 'none',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    background: active ? 'var(--bg-elevated)' : 'transparent',
                    border: active ? '1px solid var(--border-hairline)' : '1px solid transparent',
                  }}
                >
                  <span style={{ color: active ? 'var(--text-primary)' : 'var(--text-muted)', display: 'inline-flex' }}>
                    {item.icon}
                  </span>
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 14, display: 'grid', gap: 8 }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', paddingLeft: 4 }}>Demo Persona</div>
          <select
            aria-label="Demo Persona Switcher"
            className="select"
            style={{ fontSize: 12, padding: '7px 10px' }}
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) void handleQuickSwitch(e.target.value);
            }}
          >
            <option value="" disabled>
              Switch persona...
            </option>
            {DEMO_PERSONAS.map((p) => (
              <option key={p.email} value={p.email}>
                {p.label}
              </option>
            ))}
          </select>
          <button
            className="btn btn-ghost"
            style={{ justifyContent: 'flex-start', padding: '7px 10px', fontSize: 12 }}
            onClick={() => {
              clearToken();
              router.push('/login');
            }}
          >
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </aside>

      <div style={{ minWidth: 0 }}>
        <header
          style={{
            borderBottom: '1px solid var(--border-hairline)',
            padding: '22px 28px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <div>
            <h1 style={{ fontSize: 24, margin: 0 }}>{title}</h1>
            {subtitle && (
              <p style={{ margin: '5px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                {subtitle}
              </p>
            )}
          </div>
          {actions && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{actions}</div>}
        </header>

        <main style={{ maxWidth: 1100, padding: '24px 28px' }}>{children}</main>
      </div>

      <nav className="app-mobile-bar">
        {nav.slice(0, 5).map((item) => {
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 3,
                fontSize: 10,
                textDecoration: 'none',
                color: active ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
