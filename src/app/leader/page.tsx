'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { LEADER_PIN, verifyLeaderPin } from '@/lib/firebase';
import { LeaderDashboard } from '@/components/LeaderDashboard';
import {
  LEADER_PIN_STORAGE_KEY,
  LEADER_UNLOCKED_KEY,
  clearLeaderPersistence,
  setSavedLastRoute
} from '@/components/PwaRouteMemory';

function readPersistedLeaderPin(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const unlockedFlag = window.localStorage.getItem(LEADER_UNLOCKED_KEY);
    if (!unlockedFlag) return null;

    // Support both exact "true" string and legacy JSON object format
    if (unlockedFlag === 'true') {
      const savedPin = window.localStorage.getItem(LEADER_PIN_STORAGE_KEY) || LEADER_PIN;
      if (verifyLeaderPin(savedPin)) {
        return savedPin;
      }
      return LEADER_PIN;
    }

    const parsed = JSON.parse(unlockedFlag) as { unlocked?: boolean; pin?: string; expiresAtMs?: number };
    if (
      parsed &&
      parsed.unlocked === true &&
      typeof parsed.pin === 'string' &&
      verifyLeaderPin(parsed.pin)
    ) {
      // Upgrade legacy format to clean "true" + separate PIN key
      window.localStorage.setItem(LEADER_UNLOCKED_KEY, 'true');
      window.localStorage.setItem(LEADER_PIN_STORAGE_KEY, parsed.pin);
      return parsed.pin;
    }

    window.localStorage.removeItem(LEADER_UNLOCKED_KEY);
    window.localStorage.removeItem(LEADER_PIN_STORAGE_KEY);
    return null;
  } catch {
    return null;
  }
}

export default function LeaderPage() {
  const [hydrated, setHydrated] = useState(false);
  const [verifiedPin, setVerifiedPin] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  useEffect(() => {
    setSavedLastRoute('/leader');
    const savedPin = readPersistedLeaderPin();
    if (savedPin) {
      setVerifiedPin(savedPin);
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
      setSavedLastRoute('/leader');
      try {
        window.localStorage.setItem(LEADER_UNLOCKED_KEY, 'true');
        window.localStorage.setItem(LEADER_PIN_STORAGE_KEY, trimmed);
      } catch {
        // Ignore localStorage errors
      }
    } else {
      setPinError('الرمز السري غير صحيح، يرجى المحاولة مرة أخرى.');
    }
  }

  function handleLock() {
    setVerifiedPin(null);
    setPinInput('');
    setPinError(null);
    clearLeaderPersistence();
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
            <Link
              href="/"
              className="text-link-btn"
              onClick={() => setSavedLastRoute('/')}
            >
              ← العودة إلى صفحة امتنان الرئيسية
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <LeaderDashboard leaderPin={verifiedPin} onLock={handleLock} />;
}
