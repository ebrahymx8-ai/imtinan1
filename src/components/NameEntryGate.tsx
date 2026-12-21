'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { setSavedLastRoute } from './PwaRouteMemory';
import {
  generateMemberUuid,
  saveLocalMemberIdentity,
  upsertDirectMemberProfile,
  type LocalMemberIdentity
} from '@/lib/firestore-sync';

export function NameEntryGate({
  onEnter
}: {
  onEnter: (identity: LocalMemberIdentity) => void;
}) {
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = name.trim() || 'مشتركة امتنان';
    setSubmitting(true);

    const identity: LocalMemberIdentity = {
      uid: generateMemberUuid(),
      name: cleanName,
      createdAtMs: Date.now()
    };

    saveLocalMemberIdentity(identity);

    try {
      await upsertDirectMemberProfile(identity);
    } catch {
      // Offline / local fallback still works immediately
    } finally {
      // Notify leader device in background when a new member joins
      fetch('/api/push/notify-leader', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'new_member',
          memberName: cleanName
        })
      }).catch(() => {});

      setSubmitting(false);
      onEnter(identity);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="brand-emblem auth-emblem">
            <img src="/assets/icon.svg" alt="أيقونة امتنان" className="brand-icon-img" />
          </div>
          <div>
            <div className="title-row">
              <h1 className="app-title">امتنان</h1>
              <span className="sparkle-pill">يومكِ المشرق ✨</span>
            </div>
            <p className="today-date">
              اكتبي اسمكِ فقط للبدء مباشرةً في متابعة عاداتكِ اليومية وحفظ إنجازكِ
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="auth-form">
          <div className="form-group">
            <label htmlFor="memberNameInput" className="form-label">
              اسمكِ الجميل
            </label>
            <input
              id="memberNameInput"
              type="text"
              className="form-input"
              placeholder="مثال: امتنان، سارة، نورة..."
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              autoFocus
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-full auth-submit-btn"
            disabled={submitting}
          >
            {submitting ? 'جاري تجهيز يومكِ...' : 'ابدئي الآن 🌸'}
          </button>
        </form>

        <p className="auth-hint">
          بدون إيميل أو كلمة مرور — يُحفظ اسمكِ ومعرّفكِ تلقائياً على جهازكِ وتتزامن عاداتكِ لحظياً.
        </p>

        <div style={{ textAlign: 'center', paddingTop: '0.25rem' }}>
          <Link
            href="/leader"
            className="text-link-btn"
            onClick={() => setSavedLastRoute('/leader')}
          >
            👑 دخول لوحة الليدر (برمز PIN)
          </Link>
        </div>
      </div>
    </div>
  );
}
