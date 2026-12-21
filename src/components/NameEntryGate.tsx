'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { setSavedLastRoute } from './PwaRouteMemory';
import { notifyLeader } from '@/lib/push-client';
import {
  saveLocalMemberIdentity,
  upsertDirectMemberProfile,
  type LocalMemberIdentity
} from '@/lib/firestore-sync';
import {
  evaluateOrRequestMemberAccess,
  getMemberAccess,
  signInWithAccessCode,
  submitRejoinRequest,
  subscribeMemberAccess,
  withTimeout,
  type MemberAccessDoc
} from '@/lib/member-access';

type EntryTab = 'name' | 'code';

export function NameEntryGate({
  initialAccess = null,
  onEnter
}: {
  initialAccess?: MemberAccessDoc | null;
  onEnter: (identity: LocalMemberIdentity) => void;
}) {
  const [entryTab, setEntryTab] = useState<EntryTab>('name');
  const [name, setName] = useState(initialAccess?.name || '');
  const [codeInput, setCodeInput] = useState('');
  const [accessState, setAccessState] = useState<MemberAccessDoc | null>(initialAccess);
  const [isChecking, setIsChecking] = useState(false);
  const [rejoinSubmitting, setRejoinSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  useEffect(() => {
    if (initialAccess) {
      setAccessState(initialAccess);
      setName(initialAccess.name);
    }
  }, [initialAccess]);

  // Live onSnapshot listener while on Pending or Kicked screen:
  // Immediately enters upon approval (and ensures users/{uid} exists), or shows Kicked screen on kick.
  useEffect(() => {
    if (!accessState || accessState.status === 'approved') return;

    let active = true;
    const unsub = subscribeMemberAccess(
      accessState.normalizedName,
      (liveDoc) => {
        if (!active || !liveDoc) return;
        setAccessState(liveDoc);

        if (liveDoc.status === 'approved') {
          const identity: LocalMemberIdentity = {
            uid: liveDoc.uid,
            name: liveDoc.name,
            accessCode: liveDoc.accessCode || null,
            createdAtMs: liveDoc.requestedAtMs || Date.now()
          };
          saveLocalMemberIdentity(identity);
          void withTimeout(upsertDirectMemberProfile(identity), 6000).catch(() => {});
          onEnter(identity);
        }
      },
      (err) => {
        if (!active) return;
        setErrorMessage(
          `تعذّر الاتصال المباشر بـ Firestore: ${err.message || 'يرجى الضغط على تحديث الحالة'}`
        );
      }
    );

    return () => {
      active = false;
      unsub();
    };
  }, [accessState, onEnter]);

  async function handleNameSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setErrorMessage('يرجى كتابة اسمكِ أولاً.');
      return;
    }

    setIsChecking(true);
    setErrorMessage(null);
    setInfoMessage(null);

    try {
      const { access, createdNewRequest } = await evaluateOrRequestMemberAccess(cleanName);

      if (access.status === 'approved') {
        const identity: LocalMemberIdentity = {
          uid: access.uid,
          name: access.name,
          accessCode: access.accessCode || null,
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
        err instanceof Error && err.message
          ? err.message
          : 'تعذّر الاتصال بـ Firestore — يرجى المحاولة مرة أخرى.';
      setErrorMessage(msg);
    } finally {
      setIsChecking(false);
    }
  }

  async function handleCodeSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanCode = codeInput.replace(/\D/g, '').slice(0, 4);
    if (cleanCode.length !== 4) {
      setErrorMessage('يرجى إدخال رمز الدخول المكوّن من 4 أرقام.');
      return;
    }

    setIsChecking(true);
    setErrorMessage(null);
    setInfoMessage(null);

    try {
      const result = await signInWithAccessCode(cleanCode);
      if (!result.ok) {
        if (result.reason === 'kicked' && result.access) {
          setAccessState(result.access);
          return;
        }
        setErrorMessage(result.message);
        return;
      }

      const identity: LocalMemberIdentity = {
        uid: result.access.uid,
        name: result.access.name,
        accessCode: result.access.accessCode || cleanCode,
        createdAtMs: result.access.requestedAtMs || Date.now()
      };
      saveLocalMemberIdentity(identity);
      onEnter(identity);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذّر التحقق من رمز الدخول — تأكدي من الاتصال بالإنترنت وحاولي مجدداً.';
      setErrorMessage(msg);
    } finally {
      setIsChecking(false);
    }
  }

  async function handleRefreshStatus() {
    if (!accessState || isChecking) return;
    setIsChecking(true);
    setErrorMessage(null);
    setInfoMessage(null);

    try {
      const latest = await getMemberAccess(accessState.normalizedName);
      if (!latest) {
        setErrorMessage('لم يتم العثور على الطلب في قاعدة البيانات — يمكنكِ إعادة إرساله.');
        return;
      }
      setAccessState(latest);
      if (latest.status === 'approved') {
        const identity: LocalMemberIdentity = {
          uid: latest.uid,
          name: latest.name,
          accessCode: latest.accessCode || null,
          createdAtMs: latest.requestedAtMs || Date.now()
        };
        saveLocalMemberIdentity(identity);
        await withTimeout(upsertDirectMemberProfile(identity), 6000).catch(() => {});
        onEnter(identity);
      } else if (latest.status === 'pending') {
        setInfoMessage('لا يزال طلبكِ بانتظار موافقة الليدر ⏳');
      } else if (latest.status === 'kicked') {
        setInfoMessage('حالة الحساب: مستبعد — يمكنكِ إرسال طلب إعادة الانضمام.');
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذّر تحديث الحالة من Firestore — حاولي مرة أخرى.';
      setErrorMessage(msg);
    } finally {
      setIsChecking(false);
    }
  }

  async function handleRequestRejoin() {
    if (!accessState || rejoinSubmitting) return;
    setRejoinSubmitting(true);
    setErrorMessage(null);
    setInfoMessage(null);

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
      setInfoMessage('تم إرسال طلب إعادة الانضمام إلى الليدر بنجاح 💌');
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذّر إرسال طلب إعادة الانضمام — يرجى المحاولة مرة أخرى.';
      setErrorMessage(msg);
    } finally {
      setRejoinSubmitting(false);
    }
  }

  function handleBackToEntry() {
    setAccessState(null);
    setErrorMessage(null);
    setInfoMessage(null);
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

          {errorMessage && (
            <div className="auth-error-box" role="alert">
              ⚠️ {errorMessage}
            </div>
          )}
          {infoMessage && <div className="leader-push-feedback">{infoMessage}</div>}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            <button
              type="button"
              className="btn btn-primary btn-full auth-submit-btn"
              disabled={isChecking}
              onClick={handleRefreshStatus}
            >
              {isChecking ? 'جاري التحقق...' : '🔄 تحديث الحالة'}
            </button>
            <button
              type="button"
              className="btn btn-soft btn-full"
              onClick={handleBackToEntry}
            >
              العودة أو الدخول برمز 4 أرقام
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
              تم استبعاد الحساب <strong>&quot;{accessState.name}&quot;</strong> وتعطيل رمز الدخول
              السابق. يمكنكِ إرسال طلب إعادة انضمام للمراجعة.
            </p>
          </div>

          {errorMessage && (
            <div className="auth-error-box" role="alert">
              ⚠️ {errorMessage}
            </div>
          )}
          {infoMessage && <div className="leader-push-feedback">{infoMessage}</div>}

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
              onClick={handleBackToEntry}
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

  // Default Entry Card: Name Join OR 4-Digit Access Code Login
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
              ادخلي برمزكِ المكوّن من 4 أرقام أو سجّلي اسمكِ لطلب الانضمام
            </p>
          </div>
        </div>

        <div className="mode-tabs" role="tablist">
          <button
            type="button"
            className={`mode-tab ${entryTab === 'name' ? 'active' : ''}`}
            onClick={() => {
              setEntryTab('name');
              setErrorMessage(null);
            }}
          >
            الدخول بالاسم 🌸
          </button>
          <button
            type="button"
            className={`mode-tab ${entryTab === 'code' ? 'active' : ''}`}
            onClick={() => {
              setEntryTab('code');
              setErrorMessage(null);
            }}
          >
            لدي رمز دخول 🔑
          </button>
        </div>

        {entryTab === 'name' ? (
          <form onSubmit={handleNameSubmit} className="auth-form">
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

            {errorMessage && (
              <div className="auth-error-box" role="alert">
                ⚠️ {errorMessage}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary btn-full auth-submit-btn"
              disabled={isChecking}
            >
              {isChecking ? 'جاري التحقق...' : 'دخول 🌸'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleCodeSubmit} className="auth-form">
            <div className="form-group">
              <label htmlFor="memberAccessCodeInput" className="form-label">
                رمز الدخول الشخصي (4 أرقام فقط)
              </label>
              <input
                id="memberAccessCodeInput"
                type="text"
                inputMode="numeric"
                pattern="[0-9]{4}"
                maxLength={4}
                className="form-input num-input"
                placeholder="0000"
                value={codeInput}
                onChange={(e) => {
                  const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 4);
                  setCodeInput(digitsOnly);
                  if (errorMessage) setErrorMessage(null);
                }}
                required
                autoFocus
                autoComplete="one-time-code"
              />
            </div>

            {errorMessage && (
              <div className="auth-error-box" role="alert">
                ⚠️ {errorMessage}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary btn-full auth-submit-btn"
              disabled={isChecking || codeInput.length !== 4}
            >
              {isChecking ? 'جاري التحقق...' : 'استعادة حسابي بالرمز 🔑'}
            </button>
          </form>
        )}

        <p className="auth-hint">
          {entryTab === 'code'
            ? 'أدخلي الرمز المكوّن من 4 أرقام للعودة مباشرة إلى نفس حسابكِ ونقاطكِ ومهامكِ.'
            : 'بدون إيميل أو كلمة مرور — في حال كنتِ مشتركة جديدة سيصل طلبكِ إلى الليدر للموافقة وإصدار رمز دخول لكِ.'}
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
