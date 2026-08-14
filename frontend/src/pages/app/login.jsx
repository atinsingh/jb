'use client';

import { useState, useEffect } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { appRoute } from '@/components/app/appRoutes';
import Logo from '@/components/brand/Logo';
import { API_URL } from '@/config/api';
import { useAuth } from '@/context/AuthContext';
import Button from '@/components/app/ui/Button';

export default function AppLogin() {
  const router = useRouter();
  const auth = useAuth() || {};
  const { user, loading } = auth;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Employer-branded sign-in when arriving from the employer marketing site
  // (/app/login?as=employer). Copy + accent adapt; the flow is otherwise
  // identical and the post-login redirect stays role-aware.
  const asEmployer = router.query.as === 'employer';
  const accentColor = asEmployer ? 'var(--jb-a-blue-ink)' : 'var(--jb-a-accent-2)';
  const copy = asEmployer
    ? {
        badge: 'Welcome back',
        heading: ['Log in to keep', 'hiring on autopilot.'],
        sub: 'Your candidates, interviews and AI recruiter are waiting.',
        signupHref: '/app/signup?as=employer',
        aside: 'Your recruiting copilot, still working',
        stat1: ['37', 'screened overnight'],
        stat2: ['8', 'interviews booked'],
        promise: 'Every shortlist shows the reasoning behind it, and nothing is sent without your approval.',
        trust: 'Free to post your first role · No card required',
      }
    : {
        badge: 'Welcome back',
        heading: ['Log in to keep', 'the search running.'],
        sub: 'Your matches and auto-applications are waiting.',
        signupHref: '/app/signup',
        aside: 'Your copilot, still working',
        stat1: ['14', 'new matches'],
        stat2: ['6', 'auto-applied'],
        promise: 'Every match shows why it fits, and nothing is submitted until you approve it.',
        trust: 'Free to start · You approve every application',
      };

  // Role-aware landing: employers go to the employer surface, human career
  // agents to the concierge console, everyone else to the candidate app.
  const landingFor = (u) =>
    u?.role === 'ROLE_EMPLOYER'
      ? '/employer/dashboard'
      : u?.role === 'ROLE_AGENT'
      ? '/agent/dashboard'
      : appRoute('App Dashboard.dc.html');

  // If already authenticated, bounce to the right dashboard.
  useEffect(() => {
    if (!loading && user) {
      router.replace(landingFor(user));
    }
  }, [loading, user, router]);

  const startOAuth = (provider) => {
    window.location.href = `${API_URL}/api/auth/${provider}`;
  };

  // Email/password sign-in via AuthContext (POST /api/auth/login).
  const handleEmailLogin = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    if (!auth.login || submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const result = await auth.login(email, password);
      router.replace(landingFor(result?.user));
    } catch (err) {
      setError(err?.message || 'Could not sign in. Check your email and password.');
    } finally {
      setSubmitting(false);
    }
  };

  const fieldStyle = { width: '100%', fontSize: 15, color: 'var(--jb-a-ink)', background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line-strong)', borderRadius: 12, padding: '13px 15px' };
  const oauthBtnStyle = { background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line-strong)', color: 'var(--jb-a-ink)' };

  return (
    <>
      <Head>
        <title>Log in — Jobocate</title>
      </Head>

      <style jsx>{`
        .jb-field:focus { outline: none; border-color: var(--jb-a-accent); box-shadow: 0 0 0 3px var(--jb-a-tint); }
      `}</style>

      <div className="grid grid-cols-1 md:grid-cols-2 min-h-screen font-sans" style={{ background: 'var(--jb-a-stage)', color: 'var(--jb-a-ink)' }}>
        {/* FORM SIDE */}
        <div className="flex flex-col px-6 py-10 sm:px-14">
          <Link href={appRoute('Jobocate Home.dc.html')} className="flex items-center gap-[9px] no-underline">
            {/* Was a hand-rolled "Jobocate." wordmark, so the auth screens
                carried a different logo from every other page. */}
            <Logo size={26} />
          </Link>

          <div className="flex-1 flex flex-col justify-center w-full max-w-[400px] mx-auto animate-rise-in">
            <div className="inline-flex self-start items-center gap-2 rounded-full px-[13px] py-[6px] mb-[22px]" style={{ border: '1px solid var(--jb-a-line-strong)' }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: accentColor }} />
              <span className="font-mono text-[11px] tracking-[0.1em] uppercase" style={{ color: 'var(--jb-a-ink-muted)' }}>
                {copy.badge}
              </span>
            </div>

            <h1 className="font-display text-[46px] leading-[1.02] tracking-[-0.01em] mb-2.5" style={{ fontWeight: 700 }}>
              {copy.heading[0]}
              <br />
              {copy.heading[1]}
            </h1>
            <p className="text-[15.5px] mb-[30px]" style={{ color: 'var(--jb-a-ink-2)' }}>{copy.sub}</p>

            {/* OAUTH BUTTONS */}
            <div className="flex gap-[11px] mb-[22px]">
              <button
                type="button"
                onClick={() => startOAuth('google')}
                className="flex-1 flex items-center justify-center gap-[9px] rounded-xl p-3 cursor-pointer font-sans text-sm font-semibold"
                style={oauthBtnStyle}
              >
                <span className="w-[18px] h-[18px] rounded-full bg-[conic-gradient(from_-45deg,#EA4335,#FBBC05,#34A853,#4285F4,#EA4335)]" />
                Google
              </button>
              <button
                type="button"
                onClick={() => startOAuth('linkedin')}
                className="flex-1 flex items-center justify-center gap-[9px] rounded-xl p-3 cursor-pointer font-sans text-sm font-semibold"
                style={oauthBtnStyle}
              >
                <span className="w-[18px] h-[18px] rounded bg-[#0A66C2] text-white flex items-center justify-center font-display font-extrabold text-[11px]">
                  in
                </span>
                LinkedIn
              </button>
            </div>

            <div className="flex items-center gap-3.5 mb-[22px]">
              <span className="flex-1 h-px" style={{ background: 'var(--jb-a-line)' }} />
              <span className="font-mono text-[11px] uppercase tracking-[0.08em]" style={{ color: 'var(--jb-a-ink-muted)' }}>
                or with email
              </span>
              <span className="flex-1 h-px" style={{ background: 'var(--jb-a-line)' }} />
            </div>

            <label htmlFor="login-email" className="block text-[13px] font-semibold mb-[7px]" style={{ color: 'var(--jb-a-ink)' }}>Email</label>
            <input
              id="login-email"
              name="email"
              autoComplete="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="jb-field mb-[18px]"
              style={fieldStyle}
            />

            <div className="flex items-center justify-between mb-[7px]">
              <label htmlFor="login-password" className="text-[13px] font-semibold" style={{ color: 'var(--jb-a-ink)' }}>Password</label>
              <a href="#" className="text-[13px] font-semibold no-underline" style={{ color: 'var(--jb-a-accent)' }}>
                Forgot?
              </a>
            </div>
            <input
              id="login-password"
              name="password"
              autoComplete="current-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleEmailLogin(e); }}
              className="jb-field mb-[22px]"
              style={fieldStyle}
            />

            {error ? (
              <div className="text-[13px] rounded-[10px] px-[13px] py-2.5 mb-3.5" style={{ color: 'var(--jb-a-danger-ink)', background: 'var(--jb-a-danger-bg)', border: '1px solid var(--jb-a-danger-line)' }}>
                {error}
              </div>
            ) : null}

            {/* Primary action: email/password sign-in via AuthContext. */}
            <Button onClick={handleEmailLogin} disabled={submitting} style={{ width: '100%', borderRadius: 999, fontSize: 16, padding: 15 }}>
              {submitting ? 'Signing in…' : 'Log in'} <span style={{ fontSize: 18 }}>→</span>
            </Button>

            <p className="text-sm text-center mt-[26px]" style={{ color: 'var(--jb-a-ink-2)' }}>
              New here?{' '}
              <Link href={copy.signupHref} className="font-semibold no-underline" style={{ color: accentColor }}>
                Create an account
              </Link>
            </p>
          </div>

          <div className="font-mono text-[11px]" style={{ color: 'var(--jb-a-ink-muted)' }}>© 2026 Jobocate</div>
        </div>

        {/* BRAND SIDE — hidden on mobile so the form gets the full width. */}
        <div className="relative overflow-hidden p-12 hidden md:flex md:flex-col md:justify-between" style={{ background: 'var(--jb-a-invert)' }}>
          <div
            className="absolute inset-0 pointer-events-none"
            style={{ background: 'radial-gradient(circle at 80% 10%, var(--jb-a-glow-accent), transparent 55%), radial-gradient(circle at 10% 100%, var(--jb-a-glow-accent), transparent 50%)' }}
          />

          <div className="relative font-mono text-[11px] tracking-[0.14em] uppercase" style={{ color: 'var(--jb-a-accent-2)' }}>
            — {copy.aside}
          </div>

          <div className="relative">
            <div className="rounded-2xl p-5 shadow-[0_30px_60px_-28px_rgba(0,0,0,0.6)] mb-6" style={{ background: 'var(--jb-a-invert-panel)', border: '1px solid var(--jb-a-line)' }}>
              <div className="flex items-center justify-between mb-4">
                <span className="text-[13px] font-bold" style={{ color: 'var(--jb-a-invert-ink)' }}>While you were away</span>
                <span className="font-mono text-[11px]" style={{ color: 'var(--jb-a-accent-2)' }}>● live</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-[10px] p-[13px]" style={{ background: 'var(--jb-a-invert)' }}>
                  <div className="font-mono text-2xl font-semibold" style={{ color: 'var(--jb-a-invert-ink)' }}>{copy.stat1[0]}</div>
                  <div className="text-xs" style={{ color: 'var(--jb-a-invert-muted)' }}>{copy.stat1[1]}</div>
                </div>
                <div className="rounded-[10px] p-[13px]" style={{ background: 'var(--jb-a-invert)' }}>
                  <div className="font-mono text-2xl font-semibold" style={{ color: 'var(--jb-a-accent-2)' }}>{copy.stat2[0]}</div>
                  <div className="text-xs" style={{ color: 'var(--jb-a-invert-muted)' }}>{copy.stat2[1]}</div>
                </div>
              </div>
            </div>

            {/*
              An attributed testimonial ran here — "Marcus Johnson, Product
              Manager at Stripe" for candidates, "Dana Whitfield, Head of Talent
              at Northwind" for employers. Neither person nor customer exists.
              Replaced with a factual statement of how the product behaves.
            */}
            <p className="font-display text-[30px] leading-[1.2] m-0 max-w-[420px]" style={{ color: 'var(--jb-a-invert-ink)', fontWeight: 500 }}>
              {copy.promise}
            </p>
          </div>

          <div className="relative flex items-center gap-2 text-[13px]" style={{ color: 'var(--jb-a-invert-muted)' }}>
            <span style={{ color: accentColor }}>✓</span>
            {copy.trust}
          </div>
        </div>
      </div>
    </>
  );
}
