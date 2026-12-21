'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { verifyLeaderPin } from '@/lib/firebase';
import { LeaderDashboard } from '@/components/LeaderDashboard';

const LEADER_PIN_SESSION_KEY = 'imtinan_leader_pin_value_v1';

export default function LeaderPage() {
  const [hydrated, setHydrated] = useState(false);
  const [verifiedPin, setVerifiedPin] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const saved = window.sessionStorage.getItem(LEADER_PIN_SESSION_KEY);
      if (saved && verifyLeaderPin(saved)) {
        setVerifiedPin(saved);
      }
    } catch {
      // Ignore sessionStorage errors
    }
    setHydrated(true);
  }, []);

  function handlePinSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = pinInput.trim();
    if (verifyLeaderPin(trimmed)) {
      setPinError(null);
      setVerifiedPin(trimmed);
      setPinInput('');
      try {
        window.sessionStorage.setItem(LEADER_PIN_SESSION_KEY, trimmed);
      } catch {
        // Ignore sessionStorage errors
      }
    } else {
      setPinError('الرمز السري غير صحيح، يرجى المحاولة مرة أخرى.');
    }
  }

  function handleLock() {
    setVerifiedPin(null);
    setPinInput('');
    setPinError(null);
    try {
      window.sessionStorage.removeItem(LEADER_PIN_SESSION_KEY);
    } catch {
      // Ignore sessionStorage errors
    }
  }

  if (!hydrated) {
    return (
      <div className="loading-shell">
        <div className="loading-spinner" />
        <p>جاري تحميل لوحة الليدر...</p>
      </div>
    );
  }

  if (!verifiedPin) {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <div className="auth-brand">
            <div className="brand-emblem auth-emblem">
              <img src="/assets/icon.svg" alt="أيقونة امتنان" className="brand-icon-img" />
            </div>
            <div>
              <div className="title-row">
                <h1 className="app-title">لوحة الليدر</h1>
                <span className="sparkle-pill">محمية بـ PIN 👑</span>
              </div>
              <p className="today-date">أدخل الرمز السري لعرض متابعة جميع المشتركين لحظياً</p>
            </div>
          </div>

          <form onSubmit={handlePinSubmit} className="auth-form">
            <div className="form-group">
              <label htmlFor="leaderPinInput" className="form-label">
                الرمز السري (PIN)
              </label>
              <input
                id="leaderPinInput"
                type="password"
                inputMode="numeric"
                className="form-input num-input"
                placeholder="••••"
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value);
                  if (pinError) setPinError(null);
                }}
                required
                autoFocus
                autoComplete="off"
              />
            </div>

            {pinError && (
              <div className="auth-error-box" role="alert">
                ⚠️ {pinError}
              </div>
            )}

            <button type="submit" className="btn btn-primary btn-full auth-submit-btn">
              دخول لوحة الليدر 👑
            </button>
          </form>

          <div style={{ textAlign: 'center', paddingTop: '0.25rem' }}>
            <Link href="/" className="text-link-btn">
              ← العودة إلى صفحة امتنان الرئيسية
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <LeaderDashboard leaderPin={verifiedPin} onLock={handleLock} />;
}
