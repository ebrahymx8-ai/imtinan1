'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { setSavedLastRoute } from './PwaRouteMemory';
import { notifyLeader } from '@/lib/push-client';
import {
  saveLocalMemberIdentity,
  type LocalMemberIdentity
} from '@/lib/firestore-sync';
import {
  evaluateOrRequestMemberAccess,
  getMemberAccess,
  submitRejoinRequest,
  subscribeMemberAccess,
  type MemberAccessDoc
} from '@/lib/member-access';

export function NameEntryGate({
  initialAccess = null,
  onEnter
}: {
  initialAccess?: MemberAccessDoc | null;
  onEnter: (identity: LocalMemberIdentity) => void;
}) {
  const [name, setName] = useState(initialAccess?.name || '');
  const [accessState, setAccessState] = useState<MemberAccessDoc | null>(initialAccess);
  const [submitting, setSubmitting] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [rejoinSubmitting, setRejoinSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (initialAccess) {
      setAccessState(initialAccess);
      setName(initialAccess.name);
    }
  }, [initialAccess]);

  // Real-time listener while waiting in pending or kicked screen:
  // As soon as the Leader approves, automatically enter the tracker!
  useEffect(() => {
    if (!accessState || accessState.status === 'approved') return;

    const unsub = subscribeMemberAccess(accessState.normalizedName, (liveDoc) => {
      if (!liveDoc) return;
      setAccessState(liveDoc);
      if (liveDoc.status === 'approved') {
        const identity: LocalMemberIdentity = {
          uid: liveDoc.uid,
          name: liveDoc.name,
          createdAtMs: liveDoc.requestedAtMs || Date.now()
        };
        saveLocalMemberIdentity(identity);
        onEnter(identity);
      }
    });

    return () => unsub();
  }, [accessState, onEnter]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setStatusMessage('يرجى كتابة اسمكِ أولاً.');
      return;
    }

    setSubmitting(true);
    setStatusMessage(null);

    try {
      const { access, createdNewRequest } = await evaluateOrRequestMemberAccess(cleanName);

      if (access.status === 'approved') {
        const identity: LocalMemberIdentity = {
          uid: access.uid,
          name: access.name,
          createdAtMs: access.requestedAtMs || Date.now()
        };
        saveLocalMemberIdentity(identity);
        onEnter(identity);
        return;
      }

      if (access.status === 'pending' && createdNewRequest) {
        notifyLeader(
          '🔔 طلب انضمام جديد',
          `👤 ${access.name} يطلب الانضمام إلى امتنان (بانتظار موافقتك)`
        );
      }

      setAccessState(access);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذّر التحقق من حالة الحساب، يرجى المحاولة مرة أخرى.';
      setStatusMessage(msg);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRefreshStatus() {
    if (!accessState || checkingStatus) return;
    setCheckingStatus(true);
    setStatusMessage(null);
    try {
      const latest = await getMemberAccess(accessState.normalizedName);
      if (!latest) {
        setStatusMessage('لم يتم العثور على الطلب، يمكنكِ إعادة المحاولة.');
        return;
      }
      setAccessState(latest);
      if (latest.status === 'approved') {
        const identity: LocalMemberIdentity = {
          uid: latest.uid,
          name: latest.name,
          createdAtMs: latest.requestedAtMs || Date.now()
        };
        saveLocalMemberIdentity(identity);
        onEnter(identity);
      } else if (latest.status === 'pending') {
        setStatusMessage('لا يزال طلبكِ بانتظار موافقة الليدر ⏳');
      } else if (latest.status === 'kicked') {
        setStatusMessage('حالة الحساب: مستبعد — يمكنكِ إرسال طلب إعادة الانضمام.');
      }
    } catch {
      setStatusMessage('تعذّر تحديث الحالة الآن، حاولي مجدداً.');
    } finally {
      setCheckingStatus(false);
    }
  }

  async function handleRequestRejoin() {
    if (!accessState || rejoinSubmitting) return;
    setRejoinSubmitting(true);
    setStatusMessage(null);
    try {
      const updated = await submitRejoinRequest({
        name: accessState.name,
        uid: accessState.uid
      });
      setAccessState(updated);
      notifyLeader(
        '🔄 طلب إعادة انضمام',
        `🔄 ${updated.name} يطلب إعادة الانضمام إلى امتنان (بانتظار موافقتك)`
      );
      setStatusMessage('تم إرسال طلب إعادة الانضمام إلى الليدر بنجاح 💌');
    } catch {
      setStatusMessage('تعذّر إرسال طلب إعادة الانضمام، يرجى المحاولة مرة أخرى.');
    } finally {
      setRejoinSubmitting(false);
    }
  }

  function handleUseDifferentName() {
    setAccessState(null);
    setName('');
    setStatusMessage(null);
  }

  // Pending Approval Waiting Screen
  if (accessState?.status === 'pending') {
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
                <span className="sparkle-pill">بانتظار الموافقة ⏳</span>
              </div>
              <p className="today-date">أهلاً {accessState.name} 🌸</p>
            </div>
          </div>

          <div className="access-status-box is-pending" role="status">
            <div className="access-status-icon" aria-hidden="true">
              ⏳
            </div>
            <h2>طلبك بانتظار موافقة الليدر</h2>
            <p>
              تم إرسال طلب انضمامكِ بالاسم <strong>&quot;{accessState.name}&quot;</strong> إلى
              الليدر. بمجرد الموافقة ستفتح صفحتكِ تلقائياً ✨
            </p>
          </div>

          {statusMessage && <div className="leader-push-feedback">{statusMessage}</div>}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            <button
              type="button"
              className="btn btn-primary btn-full auth-submit-btn"
              disabled={checkingStatus}
              onClick={handleRefreshStatus}
            >
              {checkingStatus ? 'جاري التحقق...' : '🔄 تحديث الحالة'}
            </button>
            <button
              type="button"
              className="btn btn-soft btn-full"
              onClick={handleUseDifferentName}
            >
              العودة وتغيير الاسم
            </button>
          </div>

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

  // Kicked / Excluded Screen with Rejoin Request button
  if (accessState?.status === 'kicked') {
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
                <span className="sparkle-pill">يتطلب موافقة 🔒</span>
              </div>
              <p className="today-date">الحساب: {accessState.name}</p>
            </div>
          </div>

          <div className="access-status-box is-kicked" role="alert">
            <div className="access-status-icon" aria-hidden="true">
              🚫
            </div>
            <h2>تم استبعادك — يتطلب موافقة الليدر</h2>
            <p>
              تم استبعاد الحساب <strong>&quot;{accessState.name}&quot;</strong> من لوحة الليدر ولا
              يمكن الدخول تلقائياً. يمكنكِ إرسال طلب إعادة انضمام للمراجعة.
            </p>
          </div>

          {statusMessage && <div className="leader-push-feedback">{statusMessage}</div>}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            <button
              type="button"
              className="btn btn-primary btn-full auth-submit-btn"
              disabled={rejoinSubmitting}
              onClick={handleRequestRejoin}
            >
              {rejoinSubmitting ? 'جاري إرسال الطلب...' : '📩 طلب إعادة الانضمام'}
            </button>
            <button
              type="button"
              className="btn btn-soft btn-full"
              onClick={handleUseDifferentName}
            >
              العودة لشاشة الدخول
            </button>
          </div>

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

  // Default Name Entry Form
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
              اكتبي اسمكِ للانضمام أو الدخول إلى صفحتكِ اليومية بعد موافقة الليدر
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
              required
              autoFocus
            />
          </div>

          {statusMessage && (
            <div className="auth-error-box" role="alert">
              ⚠️ {statusMessage}
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-full auth-submit-btn"
            disabled={submitting}
          >
            {submitting ? 'جاري التحقق...' : 'دخول 🌸'}
          </button>
        </form>

        <p className="auth-hint">
          بدون إيميل أو كلمة مرور — في حال كنتِ مشتركة جديدة سيصل طلبكِ إلى الليدر للموافقة الفورية.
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
