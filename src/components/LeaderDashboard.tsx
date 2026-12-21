'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { setSavedLastRoute } from '@/components/PwaRouteMemory';
import {
  firebaseConfig,
  formatFirestoreError,
  isFirebaseConfigured
} from '@/lib/firebase';
import {
  IOS_PUSH_GUIDE_MESSAGE,
  getExistingPushSubscription,
  isIosDevice,
  isStandalonePwa,
  registerImtinanServiceWorker,
  subscribeUserToWebPush
} from '@/lib/push-client';
import {
  CORE_HABIT_TEMPLATES,
  createHabit,
  evaluateHabit,
  formatClockTime,
  formatCountdown,
  formatDurationFromMs,
  formatRelativeTimeAr,
  getDailyProgress,
  isHabitCompletedForDay,
  type ActivityLogEntry,
  type Habit
} from '@/lib/imtinan-logic';
import { HabitIcon } from '@/lib/icons';
import {
  leaderAddMemberNote,
  leaderClearMemberPunishment,
  subscribeAllMembers,
  subscribeMemberLogs,
  type UserProfileDoc
} from '@/lib/firestore-sync';
import {
  leaderApproveMemberAccess,
  leaderRegenerateAccessCode,
  leaderSetMemberKicked,
  normalizeMemberName,
  subscribeAllMemberAccess,
  type MemberAccessDoc
} from '@/lib/member-access';

type FilterMode = 'all' | 'alerts' | 'punishments' | 'completed';

interface ToastItem {
  id: string;
  message: string;
}

export function LeaderDashboard({
  leaderPin,
  onLock
}: {
  leaderPin: string;
  onLock: () => void;
}) {
  const firebaseReady = isFirebaseConfigured();
  const [members, setMembers] = useState<UserProfileDoc[]>([]);
  const [accessDocs, setAccessDocs] = useState<MemberAccessDoc[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(true);
  const [firestoreError, setFirestoreError] = useState<string | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [noteStatusMap, setNoteStatusMap] = useState<Record<string, string>>({});
  const [busyMap, setBusyMap] = useState<Record<string, boolean>>({});
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Leader Web Push subscription state
  const [leaderPushSubscribed, setLeaderPushSubscribed] = useState(false);
  const [leaderPushBusy, setLeaderPushBusy] = useState(false);
  const [leaderTestPushBusy, setLeaderTestPushBusy] = useState(false);
  const [showLeaderIosGuide, setShowLeaderIosGuide] = useState(false);

  // Push Notification Panel State
  const [pushTitle, setPushTitle] = useState('تذكير لطيف من امتنان 🌸');
  const [pushBody, setPushBody] = useState('لا تنسي متابعة عاداتكِ اليومية وإنجاز مهامكِ يا جميلة ✨');
  const [pushTargetUrl, setPushTargetUrl] = useState<'/' | '/leader'>('/');
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);

  // Logs & Kick confirmation modal state
  const [selectedLogsMember, setSelectedLogsMember] = useState<UserProfileDoc | null>(null);
  const [memberLogs, setMemberLogs] = useState<ActivityLogEntry[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [confirmKickMember, setConfirmKickMember] = useState<UserProfileDoc | null>(null);
  const [kickingUid, setKickingUid] = useState<string | null>(null);

  const pushToast = (message: string) => {
    const id = `ltoast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { id, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3500);
  };

  // Register SW & keep Leader device push subscription synced under users/leader/pushSubscriptions
  useEffect(() => {
    if (typeof window === 'undefined') return;
    registerImtinanServiceWorker().then(() => {
      getExistingPushSubscription().then((existingSub) => {
        if (existingSub) {
          setLeaderPushSubscribed(true);
          fetch('/api/push/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              uid: 'leader',
              memberName: 'الليدر',
              subscription: existingSub.toJSON(),
              userAgent: navigator.userAgent || ''
            })
          }).catch(() => {});
        }
      });
    });
  }, []);

  const handleEnableLeaderPush = async () => {
    if (leaderPushBusy) return;
    if (isIosDevice() && !isStandalonePwa()) {
      setShowLeaderIosGuide(true);
      return;
    }
    setLeaderPushBusy(true);
    try {
      const result = await subscribeUserToWebPush({
        uid: 'leader',
        memberName: 'الليدر'
      });
      if (result.needsIosHomeScreen) {
        setShowLeaderIosGuide(true);
        return;
      }
      if (result.ok) {
        setLeaderPushSubscribed(true);
      }
      pushToast(result.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر تفعيل إشعارات الليدر.';
      pushToast(msg);
    } finally {
      setLeaderPushBusy(false);
    }
  };

  const handleTestLeaderPush = async () => {
    if (leaderTestPushBusy) return;
    setLeaderTestPushBusy(true);
    try {
      const res = await fetch('/api/push/notify-leader', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '🧪 تجربة إشعار الليدر',
          body: 'اشتراك إشعارات جهاز الليدر يعمل بنجاح ✓ (اضغط للفتح على /leader)'
        })
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sent?: number;
        failed?: number;
        totalSubscriptions?: number;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        pushToast(`فشل إرسال إشعار الليدر: ${data.error || res.status}`);
      } else if (data.totalSubscriptions === 0) {
        pushToast(
          data.message ||
            'لا يوجد اشتراك محفوظ لليدر بعد — اضغط "تفعيل إشعارات الليدر" أولاً.'
        );
      } else {
        pushToast(
          `تم إرسال إشعار تجريبي لجهاز الليدر (${data.sent || 0}/${data.totalSubscriptions}) 🔔✨`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر الاتصال بخادم الإشعارات.';
      pushToast(msg);
    } finally {
      setLeaderTestPushBusy(false);
    }
  };

  // Real-time subscription to all members in Firestore
  useEffect(() => {
    if (!firebaseReady) {
      setLoadingMembers(false);
      return;
    }

    setLoadingMembers(true);
    setFirestoreError(null);

    const unsub = subscribeAllMembers(
      (list) => {
        setMembers(list);
        setLoadingMembers(false);
      },
      (err) => {
        const parsed = formatFirestoreError(err);
        setFirestoreError(
          `خطأ Firestore (${firebaseConfig.projectId}) [${parsed.code}]: ${parsed.message}`
        );
        setLoadingMembers(false);
      }
    );

    const unsubAccess = subscribeAllMemberAccess((items) => {
      setAccessDocs(items);
    });

    return () => {
      unsub();
      unsubAccess();
    };
  }, [firebaseReady]);

  // Live 1-second clock so countdowns and red expired alerts update dynamically
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Subscribe to selected member's real-time logs
  useEffect(() => {
    if (!selectedLogsMember || !firebaseReady) {
      setMemberLogs([]);
      return;
    }
    setLoadingLogs(true);
    const unsub = subscribeMemberLogs(
      selectedLogsMember.uid,
      (logs) => {
        setMemberLogs(logs);
        setLoadingLogs(false);
      },
      () => {
        setLoadingLogs(false);
      }
    );
    return () => unsub();
  }, [selectedLogsMember, firebaseReady]);

  // Enrich each member with live evaluated habits, points, accessCode, duplicate-name flag & alerts
  const enrichedMembers = useMemo(() => {
    const nameCounts = new Map<string, number>();
    const accessByNorm = new Map<string, MemberAccessDoc>();
    accessDocs.forEach((docItem) => {
      accessByNorm.set(docItem.normalizedName, docItem);
    });
    members.forEach((m) => {
      const normalized = normalizeMemberName(m.name);
      nameCounts.set(normalized, (nameCounts.get(normalized) || 0) + 1);
    });

    return members.map((member) => {
      const summary = member.todaySummary;
      const habits: Habit[] =
        summary?.habits && summary.habits.length > 0
          ? summary.habits
          : CORE_HABIT_TEMPLATES.map((tpl) => createHabit(tpl, member.createdAtMs || now));
      const coffeeBanUntil = summary?.coffeeBanUntil ?? null;
      const progress = getDailyProgress(habits);
      const activePunishments = summary?.activePunishments || [];
      const leaderNotes = summary?.leaderNotes || [];
      const points =
        typeof summary?.points === 'number'
          ? summary.points
          : typeof member.points === 'number'
            ? member.points
            : 0;

      let expiredCount = 0;
      let warningCount = 0;

      const evaluatedHabits = habits.map((habit) => {
        const ev = evaluateHabit(habit, now, { coffeeBanUntil });
        const completed = isHabitCompletedForDay(habit);
        const isRedAlert = !completed && (ev.phase === 'expired' || ev.phase === 'banned');
        if (isRedAlert) expiredCount += 1;
        if (!completed && ev.phase === 'warning') warningCount += 1;
        return { habit, ev, completed, isRedAlert };
      });

      const completedHabitNames = evaluatedHabits
        .filter((h) => h.completed)
        .map((h) => h.habit.name);

      const normalizedName = normalizeMemberName(member.name);
      const isDuplicateName = (nameCounts.get(normalizedName) || 0) > 1;
      const shortUid = member.uid.slice(0, 6);
      const accessDoc = accessByNorm.get(normalizedName);
      const accessCode = member.accessCode || accessDoc?.accessCode || null;

      return {
        member,
        shortUid,
        accessCode,
        isDuplicateName,
        habits: evaluatedHabits,
        completedHabitNames,
        progress,
        points,
        activePunishments,
        leaderNotes,
        expiredCount,
        warningCount,
        lastActivityText: summary?.lastActivityText || 'لا يوجد نشاط مسجّل اليوم بعد',
        lastActivityAt: summary?.lastActivityAt || member.updatedAtMs
      };
    });
  }, [members, accessDocs, now]);

  // KPIs
  const kpis = useMemo(() => {
    const totalMembers = enrichedMembers.length;
    const avgPct =
      totalMembers === 0
        ? 0
        : Math.round(
            enrichedMembers.reduce((sum, item) => sum + item.progress.percentage, 0) / totalMembers
          );
    const totalPoints = enrichedMembers.reduce((sum, item) => sum + item.points, 0);
    const totalRedAlerts = enrichedMembers.reduce((sum, item) => sum + item.expiredCount, 0);
    const totalActivePunishments = enrichedMembers.reduce(
      (sum, item) => sum + item.activePunishments.length,
      0
    );
    return { totalMembers, avgPct, totalPoints, totalRedAlerts, totalActivePunishments };
  }, [enrichedMembers]);

  const pendingRequests = useMemo(
    () => accessDocs.filter((doc) => doc.status === 'pending'),
    [accessDocs]
  );

  const kickedRecords = useMemo(
    () => accessDocs.filter((doc) => doc.status === 'kicked'),
    [accessDocs]
  );

  const handleApproveAccess = async (item: MemberAccessDoc) => {
    const busyKey = `access_approve_${item.normalizedName}`;
    setBusyMap((prev) => ({ ...prev, [busyKey]: true }));
    try {
      const approved = await leaderApproveMemberAccess(item);
      pushToast(
        `تمت الموافقة على "${item.name}" وتوليد رمز الدخول: ${approved.accessCode} 🔑✓`
      );
    } catch {
      pushToast('تعذّرت الموافقة على الطلب، يرجى المحاولة مرة أخرى.');
    } finally {
      setBusyMap((prev) => ({ ...prev, [busyKey]: false }));
    }
  };

  const handleCopyMemberCode = async (memberName: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      pushToast(`تم نسخ رمز دخول "${memberName}": ${code} 📋🔑`);
    } catch {
      pushToast(`رمز دخول "${memberName}" هو: ${code} 🔑`);
    }
  };

  const handleRegenerateCode = async (member: UserProfileDoc) => {
    const busyKey = `regen_code_${member.uid}`;
    setBusyMap((prev) => ({ ...prev, [busyKey]: true }));
    try {
      const res = await leaderRegenerateAccessCode({
        uid: member.uid,
        name: member.name
      });
      pushToast(`تم تحديث رمز دخول "${member.name}" إلى: ${res.accessCode} 🔑✨`);
    } catch {
      pushToast('تعذّر تغيير رمز الدخول، يرجى المحاولة مرة أخرى.');
    } finally {
      setBusyMap((prev) => ({ ...prev, [busyKey]: false }));
    }
  };

  const handleRejectOrBanAccess = async (item: MemberAccessDoc) => {
    const busyKey = `access_ban_${item.normalizedName}`;
    setBusyMap((prev) => ({ ...prev, [busyKey]: true }));
    try {
      await leaderSetMemberKicked({
        name: item.name,
        normalizedName: item.normalizedName,
        uid: item.uid,
        requestedAtMs: item.requestedAtMs
      });
      pushToast(`تم رفض وحظر "${item.name}" بنجاح 🚫`);
    } catch {
      pushToast('تعذّر تحديث حالة الحظر، يرجى المحاولة مرة أخرى.');
    } finally {
      setBusyMap((prev) => ({ ...prev, [busyKey]: false }));
    }
  };

  // Search & Filter
  const filteredMembers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedMembers.filter((item) => {
      if (q) {
        const matchName = item.member.name.toLowerCase().includes(q);
        const matchUid = item.member.uid.toLowerCase().includes(q);
        if (!matchName && !matchUid) return false;
      }
      if (filter === 'alerts') return item.expiredCount > 0 || item.warningCount > 0;
      if (filter === 'punishments') return item.activePunishments.length > 0;
      if (filter === 'completed') return item.progress.percentage === 100;
      return true;
    });
  }, [enrichedMembers, search, filter]);

  const handleClearPunishment = async (memberUid: string, punishmentId: string | 'ALL') => {
    const busyKey = `${memberUid}_${punishmentId}`;
    setBusyMap((prev) => ({ ...prev, [busyKey]: true }));
    try {
      await leaderClearMemberPunishment(memberUid, punishmentId, 'الليدر');
      pushToast(
        punishmentId === 'ALL'
          ? 'تم تصفير جميع عقوبات المشترك بنجاح ✨'
          : 'تمت إزالة العقوبة من سجل المشترك ✓'
      );
    } catch {
      pushToast('تعذّر تحديث العقوبة، يرجى التحقق من قواعد Firestore.');
    } finally {
      setBusyMap((prev) => ({ ...prev, [busyKey]: false }));
    }
  };

  const handleAddNote = async (e: React.FormEvent, memberUid: string) => {
    e.preventDefault();
    const text = (noteDrafts[memberUid] || '').trim();
    if (!text) return;

    const busyKey = `note_${memberUid}`;
    setBusyMap((prev) => ({ ...prev, [busyKey]: true }));
    setNoteStatusMap((prev) => ({ ...prev, [memberUid]: '' }));
    try {
      await leaderAddMemberNote(memberUid, text, 'الليدر');
      setNoteDrafts((prev) => ({ ...prev, [memberUid]: '' }));

      // Automatically send Web Push notification after saving note (non-blocking for note save)
      try {
        const res = await fetch('/api/push/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pin: leaderPin,
            broadcast: false,
            uid: memberUid,
            title: '💌 ملاحظة جديدة من الليدر',
            body: text,
            url: '/'
          })
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          sent?: number;
          totalSubscriptions?: number;
          error?: string;
        };

        if (res.ok && data.ok && (data.sent || 0) > 0) {
          const msg = `✓ تم حفظ الملاحظة وإرسال إشعار لجوال المشترك (${data.sent} جهاز) 🔔`;
          setNoteStatusMap((prev) => ({ ...prev, [memberUid]: msg }));
          pushToast(msg);
        } else if (res.ok && data.ok && data.totalSubscriptions === 0) {
          const msg = '✓ تم حفظ الملاحظة (المشترك لم يفعّل إشعارات الجوال بعد)';
          setNoteStatusMap((prev) => ({ ...prev, [memberUid]: msg }));
          pushToast(msg);
        } else {
          const msg = `✓ تم حفظ الملاحظة (لم يُرسل إشعار الجوال: ${data.error || 'غير متاح'})`;
          setNoteStatusMap((prev) => ({ ...prev, [memberUid]: msg }));
          pushToast(msg);
        }
      } catch {
        const msg = '✓ تم حفظ الملاحظة (تعذّر إرسال إشعار الجوال حالياً)';
        setNoteStatusMap((prev) => ({ ...prev, [memberUid]: msg }));
        pushToast(msg);
      }
    } catch {
      pushToast('تعذّر حفظ الملاحظة، يرجى المحاولة مرة أخرى.');
    } finally {
      setBusyMap((prev) => ({ ...prev, [busyKey]: false }));
    }
  };

  const handleSendPush = async (target: { broadcast: true } | { broadcast: false; uid: string; name: string }) => {
    const busyKey = target.broadcast ? 'push_ALL' : `push_${target.uid}`;
    setBusyMap((prev) => ({ ...prev, [busyKey]: true }));
    setPushFeedback(null);
    try {
      const res = await fetch('/api/push/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: leaderPin,
          broadcast: target.broadcast,
          uid: target.broadcast ? undefined : target.uid,
          title: pushTitle.trim() || 'تذكير لطيف من امتنان 🌸',
          body: pushBody.trim() || 'لا تنسي متابعة عاداتكِ اليومية يا جميلة ✨',
          url: pushTargetUrl
        })
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sent?: number;
        deliveredMembers?: number;
        failed?: number;
        removedExpired?: number;
        totalSubscriptions?: number;
        message?: string;
        error?: string;
      };

      if (!res.ok || !data.ok) {
        const errMsg = data.error || `تعذّر إرسال الإشعار (${res.status})`;
        setPushFeedback(`⚠️ ${errMsg}`);
        pushToast(errMsg);
        return;
      }

      if (data.totalSubscriptions === 0) {
        const info =
          data.message ||
          (target.broadcast
            ? 'لا توجد أجهزة مفعّلة للإشعارات بعد.'
            : `${target.name} لم يفعّل الإشعارات على جهازه بعد.`);
        setPushFeedback(`ℹ️ ${info}`);
        pushToast(info);
        return;
      }

      const deliveredCount =
        typeof data.deliveredMembers === 'number' ? data.deliveredMembers : data.sent || 0;
      const expiredNote = data.removedExpired
        ? ` • تم تنظيف ${data.removedExpired} اشتراك منتهي`
        : '';
      const summary = target.broadcast
        ? `تم الإرسال إلى ${deliveredCount} مشترك (${data.sent || 0} جهاز)${data.failed ? ` • فشل ${data.failed}` : ''}${expiredNote} 🔔`
        : deliveredCount > 0
          ? `تم الإرسال إلى ${target.name} (${data.sent || 1} جهاز)${expiredNote} 🔔✨`
          : `لم يصل الإشعار إلى ${target.name}${expiredNote} ⚠️`;
      setPushFeedback(`✓ ${summary}`);
      pushToast(summary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر الاتصال بخادم الإشعارات.';
      setPushFeedback(`⚠️ ${msg}`);
      pushToast(msg);
    } finally {
      setBusyMap((prev) => ({ ...prev, [busyKey]: false }));
    }
  };

  const handleConfirmKickMember = async () => {
    if (!confirmKickMember) return;
    const target = confirmKickMember;
    setKickingUid(target.uid);
    try {
      const res = await fetch('/api/leader/members/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: leaderPin,
          uid: target.uid,
          memberName: target.name
        })
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };

      if (!res.ok || !data.ok) {
        pushToast(data.error || `تعذّر حذف المشترك (${res.status})`);
        return;
      }

      // Immediately update local list (in addition to Firestore onSnapshot)
      setMembers((prev) => prev.filter((m) => m.uid !== target.uid));
      if (selectedLogsMember?.uid === target.uid) {
        setSelectedLogsMember(null);
      }
      setConfirmKickMember(null);
      pushToast(`تم طرد وحذف المشترك "${target.name}" وجميع بياناته واشتراكاته بنجاح ✓`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر حذف المشترك، يرجى المحاولة مرة أخرى.';
      pushToast(msg);
    } finally {
      setKickingUid(null);
    }
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        {/* Top Leader Bar */}
        <div className="user-bar">
          <div className="user-bar-info">
            <span className="user-avatar-badge" aria-hidden="true">
              👑
            </span>
            <div>
              <div className="user-greeting">لوحة متابعة الليدر — امتنان</div>
              <div className="user-email-muted">مفتوحة برمز PIN • تحديث لحظي</div>
            </div>
            <span className="role-badge is-leader">👑 الليدر</span>
            <span className={`sync-pill ${firebaseReady ? 'synced' : 'offline'}`}>
              <span className="sync-dot" aria-hidden="true" />
              {firebaseReady
                ? `متصل بـ Firestore (${firebaseConfig.projectId}) ☁️`
                : 'Firebase غير مضبوط'}
            </span>
          </div>

          <div className="user-bar-actions">
            <button
              type="button"
              className={`pill-btn ${leaderPushSubscribed ? 'notif-granted' : 'pill-btn-primary'}`}
              disabled={leaderPushBusy}
              onClick={handleEnableLeaderPush}
            >
              <span aria-hidden="true">🔔</span>
              <span>
                {leaderPushBusy
                  ? 'جاري التفعيل...'
                  : leaderPushSubscribed
                    ? 'إشعارات الليدر مفعّلة ✓'
                    : 'تفعيل إشعارات الليدر'}
              </span>
            </button>
            <button
              type="button"
              className="pill-btn pill-btn-outline"
              disabled={leaderTestPushBusy}
              onClick={handleTestLeaderPush}
            >
              <span aria-hidden="true">🧪</span>
              <span>{leaderTestPushBusy ? 'جاري التجربة...' : 'تجربة إشعار الليدر'}</span>
            </button>
            <Link
              href="/"
              className="leader-nav-link secondary-link"
              onClick={() => setSavedLastRoute('/')}
            >
              <span>🌸</span>
              <span>صفحة العادات</span>
            </Link>
            <button type="button" className="pill-btn" onClick={onLock}>
              🔒 قفل اللوحة
            </button>
          </div>
        </div>

        {/* Brand Heading */}
        <div className="header-top">
          <div className="brand-group">
            <div className="brand-emblem">
              <img src="/assets/icon.svg" alt="أيقونة امتنان" className="brand-icon-img" />
            </div>
            <div className="brand-text">
              <div className="title-row">
                <h1 className="app-title">لوحة متابعة امتنان</h1>
                <span className="sparkle-pill">متابعة لحظية 👑</span>
              </div>
              <p className="today-date">
                جدول وبطاقات جميع المشتركين في Firestore: العادات المكتملة اليوم، النقاط، العقوبات، وآخر تحديث
              </p>
            </div>
          </div>
        </div>
      </header>

      {firestoreError && (
        <div className="auth-error-box" style={{ marginBottom: '1.25rem' }} role="alert">
          ⚠️ {firestoreError}
        </div>
      )}

      {/* Join Requests & Kicked Members Management Panel */}
      <section className="access-panel-card" aria-label="طلبات الانضمام والمطرودين">
        <div className="leader-table-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <h2>🛡️ طلبات الانضمام والمطرودين</h2>
            {pendingRequests.length > 0 && (
              <span className="count-badge">{pendingRequests.length} بانتظار الموافقة</span>
            )}
          </div>
          <span className="mini-pill">
            {pendingRequests.length} طلب • {kickedRecords.length} مطرود
          </span>
        </div>

        <div className="access-panel-body">
          {pendingRequests.length === 0 && kickedRecords.length === 0 ? (
            <p className="drawer-hint">
              لا توجد طلبات انضمام معلّقة أو حسابات مطرودة حالياً ✨
            </p>
          ) : (
            <div className="access-lists-grid">
              {/* Pending Requests */}
              {pendingRequests.length > 0 && (
                <div className="access-sublist">
                  <h3 className="access-sublist-title">
                    ⏳ طلبات بانتظار موافقة الليدر ({pendingRequests.length})
                  </h3>
                  {pendingRequests.map((item) => (
                    <div key={item.normalizedName} className="access-row is-pending">
                      <div className="access-row-info min-w-0">
                        <div className="member-name-inline">
                          <strong>{item.name}</strong>
                          <span className="duplicate-chip">
                            {item.rejoinRequested ? '🔄 طلب إعادة انضمام' : '✨ طلب جديد'}
                          </span>
                        </div>
                        <span className="member-sub-time">
                          {formatRelativeTimeAr(item.updatedAtMs, now)} •{' '}
                          {formatClockTime(item.updatedAtMs)}
                        </span>
                      </div>
                      <div className="access-row-actions">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={Boolean(busyMap[`access_approve_${item.normalizedName}`])}
                          onClick={() => handleApproveAccess(item)}
                        >
                          {busyMap[`access_approve_${item.normalizedName}`]
                            ? '...'
                            : '✓ موافقة'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-soft btn-sm"
                          disabled={Boolean(busyMap[`access_ban_${item.normalizedName}`])}
                          onClick={() => handleRejectOrBanAccess(item)}
                        >
                          🚫 رفض / حظر
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Kicked / Excluded Members */}
              {kickedRecords.length > 0 && (
                <div className="access-sublist">
                  <h3 className="access-sublist-title">
                    🚫 الحسابات المطرودة والمحظورة ({kickedRecords.length})
                  </h3>
                  {kickedRecords.map((item) => (
                    <div key={item.normalizedName} className="access-row is-kicked">
                      <div className="access-row-info min-w-0">
                        <div className="member-name-inline">
                          <strong>{item.name}</strong>
                          <span className="table-alert-tag" style={{ marginRight: 0 }}>
                            مطرود 🚫
                          </span>
                        </div>
                        <span className="member-sub-time">
                          آخر تحديث: {formatRelativeTimeAr(item.updatedAtMs, now)} •{' '}
                          {formatClockTime(item.updatedAtMs)}
                        </span>
                      </div>
                      <div className="access-row-actions">
                        <button
                          type="button"
                          className="btn btn-soft btn-sm"
                          disabled={Boolean(busyMap[`access_approve_${item.normalizedName}`])}
                          onClick={() => handleApproveAccess(item)}
                        >
                          {busyMap[`access_approve_${item.normalizedName}`]
                            ? '...'
                            : '↩️ إعادة السماح / موافقة جديدة'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* KPI Summary Cards */}
      <section className="leader-kpi-grid" aria-label="ملخص المتابعة اليومية">
        <div className="kpi-card">
          <span className="kpi-label">إجمالي المشتركين</span>
          <span className="kpi-value">{kpis.totalMembers}</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">متوسط الالتزام اليوم</span>
          <span className="kpi-value">{kpis.avgPct}%</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">مجموع النقاط اليوم</span>
          <span className="kpi-value">⭐ {kpis.totalPoints}</span>
        </div>
        <div className={`kpi-card ${kpis.totalRedAlerts > 0 ? 'kpi-alert' : ''}`}>
          <span className="kpi-label">مهام منتهية / متأخرة</span>
          <span className="kpi-value">{kpis.totalRedAlerts}</span>
        </div>
        <div className={`kpi-card ${kpis.totalActivePunishments > 0 ? 'kpi-alert' : ''}`}>
          <span className="kpi-label">عقوبات نشطة حالياً</span>
          <span className="kpi-value">{kpis.totalActivePunishments}</span>
        </div>
      </section>

      {/* Leader Push Notification Broadcast Form */}
      <form
        className="leader-push-panel"
        aria-label="إرسال إشعارات Web Push"
        onSubmit={(e) => {
          e.preventDefault();
          handleSendPush({ broadcast: true });
        }}
      >
        <div className="leader-push-head">
          <div>
            <h2>🔔 إرسال إشعار مخصص للأعضاء (Web Push)</h2>
            <p className="drawer-hint">
              اكتب عنوان ونص الرسالة ثم اضغط &quot;إرسال للجميع&quot; أو أرسلها لمشترك محدد من الجدول أو البطاقات
            </p>
          </div>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={Boolean(busyMap['push_ALL'])}
          >
            {busyMap['push_ALL'] ? 'جاري الإرسال...' : '🔔 إرسال للجميع'}
          </button>
        </div>

        <div className="leader-push-inputs">
          <div className="form-group" style={{ gap: '0.25rem' }}>
            <label htmlFor="leaderPushTitle" className="form-sublabel">
              عنوان الإشعار (Title)
            </label>
            <input
              id="leaderPushTitle"
              type="text"
              className="form-input"
              placeholder="عنوان الإشعار"
              value={pushTitle}
              onChange={(e) => setPushTitle(e.target.value)}
              maxLength={80}
              required
            />
          </div>
          <div className="form-group" style={{ gap: '0.25rem' }}>
            <label htmlFor="leaderPushBody" className="form-sublabel">
              نص الرسالة (Body)
            </label>
            <input
              id="leaderPushBody"
              type="text"
              className="form-input"
              placeholder="نص الرسالة..."
              value={pushBody}
              onChange={(e) => setPushBody(e.target.value)}
              maxLength={180}
              required
            />
          </div>
          <div className="form-group" style={{ gap: '0.25rem' }}>
            <label htmlFor="leaderPushUrl" className="form-sublabel">
              المسار عند الفتح
            </label>
            <select
              id="leaderPushUrl"
              className="form-input leader-push-select"
              value={pushTargetUrl}
              onChange={(e) => setPushTargetUrl(e.target.value === '/leader' ? '/leader' : '/')}
            >
              <option value="/">الصفحة الرئيسية (/)</option>
              <option value="/leader">لوحة الليدر (/leader)</option>
            </select>
          </div>
        </div>

        {pushFeedback && <div className="leader-push-feedback">{pushFeedback}</div>}
      </form>

      {/* Search & Filter Toolbar */}
      <section className="leader-toolbar">
        <input
          type="search"
          className="form-input leader-search"
          placeholder="ابحث باسم المشترك..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="leader-filters">
          {(
            [
              { key: 'all', label: `الكل (${enrichedMembers.length})` },
              { key: 'alerts', label: 'تنبيهات حمراء ⚠️' },
              { key: 'punishments', label: 'لديهم عقوبات 🎀' },
              { key: 'completed', label: 'مكتملون 100% 🎉' }
            ] as Array<{ key: FilterMode; label: string }>
          ).map((f) => (
            <button
              key={f.key}
              type="button"
              className={`filter-chip ${filter === f.key ? 'active' : ''}`}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </section>

      <main style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        {loadingMembers ? (
          <div className="empty-state-card">جاري تحميل بيانات المشتركين من Firestore لحظياً... 🌸</div>
        ) : filteredMembers.length === 0 ? (
          <div className="empty-state-card">
            {members.length === 0
              ? 'لا يوجد مشتركون مسجلون بعد — بمجرد دخول أي مشترك بكتابة اسمه سيظهر هنا فوراً 🌸'
              : 'لا توجد نتائج مطابقة للبحث أو الفلتر المحدد.'}
          </div>
        ) : (
          <>
            {/* Live Members Summary: Desktop Table + Mobile Stacked Cards */}
            <section className="leader-table-card" aria-label="جدول المشتركين">
              <div className="leader-table-head">
                <h2>📋 جدول جميع المشتركين ({filteredMembers.length})</h2>
                <span className="mini-pill">تحديث مباشر</span>
              </div>

              {/* Mobile View (< 768px): Full-width vertical cards with zero clipping */}
              <div className="leader-mobile-list">
                {filteredMembers.map((item) => (
                  <div
                    key={item.member.uid}
                    className={`leader-mobile-item ${item.expiredCount > 0 ? 'is-alert' : ''}`}
                  >
                    <div className="leader-mobile-top">
                      <div className="table-member-cell" style={{ minWidth: 0 }}>
                        <span className="user-avatar-badge table-avatar" aria-hidden="true">
                          {(item.member.name || 'م').slice(0, 1)}
                        </span>
                        <div className="member-id-stack">
                          <div className="member-name-inline">
                            <strong>{item.member.name}</strong>
                            <span className="uid-chip" dir="ltr">
                              #{item.shortUid}
                            </span>
                            {item.isDuplicateName && (
                              <span className="duplicate-chip">حساب مكرر</span>
                            )}
                          </div>
                          <span className="member-sub-time">
                            آخر نشاط: {formatRelativeTimeAr(item.lastActivityAt, now)} •{' '}
                            {formatClockTime(item.lastActivityAt)}
                          </span>
                        </div>
                      </div>
                      <span className="points-pill">⭐ {item.points}</span>
                    </div>

                    <div className="leader-mobile-metrics">
                      <div className="leader-mobile-metric-row">
                        <span className="metric-label">العادات اليوم:</span>
                        <span
                          className={`member-pct-pill ${item.progress.percentage === 100 ? 'is-full' : ''}`}
                        >
                          {item.progress.completed}/{item.progress.total} ({item.progress.percentage}%)
                        </span>
                      </div>
                      <div className="table-habits-names">
                        {item.completedHabitNames.length > 0
                          ? `المكتمل: ${item.completedHabitNames.join('، ')}`
                          : 'لم تُكتمل عادة بعد'}
                      </div>
                      <div className="leader-mobile-badges">
                        {item.expiredCount > 0 ? (
                          <span className="table-alert-tag">⚠️ {item.expiredCount} مهام متأخرة</span>
                        ) : (
                          <span className="table-clean-tag">✓ لا يوجد تأخير</span>
                        )}
                        {item.activePunishments.length > 0 ? (
                          <span className="table-alert-tag">
                            🎀 {item.activePunishments.length} عقوبة نشطة
                          </span>
                        ) : (
                          <span className="table-clean-tag">لا توجد عقوبات</span>
                        )}
                      </div>
                    </div>

                    <div className="leader-mobile-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={Boolean(busyMap[`push_${item.member.uid}`])}
                        onClick={() =>
                          handleSendPush({
                            broadcast: false,
                            uid: item.member.uid,
                            name: item.member.name
                          })
                        }
                      >
                        {busyMap[`push_${item.member.uid}`] ? '...' : '🔔 إرسال إشعار'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-soft btn-sm"
                        disabled={kickingUid === item.member.uid}
                        onClick={() => setConfirmKickMember(item.member)}
                      >
                        🚫 طرد / حذف
                      </button>
                      <button
                        type="button"
                        className="btn btn-soft btn-sm"
                        onClick={() => setSelectedLogsMember(item.member)}
                      >
                        📜 السجل
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop View (>= 768px): Horizontal scrollable table */}
              <div className="leader-table-scroll">
                <table className="leader-table">
                  <thead>
                    <tr>
                      <th>الاسم والمعرّف</th>
                      <th>العادات المكتملة اليوم</th>
                      <th>النقاط</th>
                      <th>العقوبات</th>
                      <th>آخر تحديث</th>
                      <th>إجراءات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredMembers.map((item) => (
                      <tr
                        key={item.member.uid}
                        className={item.expiredCount > 0 ? 'table-row-alert' : ''}
                      >
                        <td>
                          <div className="table-member-cell">
                            <span className="user-avatar-badge table-avatar" aria-hidden="true">
                              {(item.member.name || 'م').slice(0, 1)}
                            </span>
                            <div className="member-id-stack">
                              <div className="member-name-inline">
                                <strong>{item.member.name}</strong>
                                <span className="uid-chip" dir="ltr">
                                  #{item.shortUid}
                                </span>
                                {item.isDuplicateName && (
                                  <span className="duplicate-chip">مكرر</span>
                                )}
                              </div>
                              {item.expiredCount > 0 && (
                                <span className="table-alert-tag">⚠️ {item.expiredCount} متأخر</span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="table-habits-cell">
                            <span
                              className={`member-pct-pill ${item.progress.percentage === 100 ? 'is-full' : ''}`}
                            >
                              {item.progress.completed}/{item.progress.total} ({item.progress.percentage}%)
                            </span>
                            <span className="table-habits-names">
                              {item.completedHabitNames.length > 0
                                ? item.completedHabitNames.join('، ')
                                : 'لم تُكتمل عادة بعد'}
                            </span>
                          </div>
                        </td>
                        <td>
                          <span className="points-pill">⭐ {item.points}</span>
                        </td>
                        <td>
                          {item.activePunishments.length > 0 ? (
                            <span className="table-alert-tag">
                              🎀 {item.activePunishments.length} نشطة
                            </span>
                          ) : (
                            <span className="table-clean-tag">لا يوجد ✓</span>
                          )}
                        </td>
                        <td>
                          <div className="table-time-cell">
                            <strong>{formatRelativeTimeAr(item.lastActivityAt, now)}</strong>
                            <span>{formatClockTime(item.lastActivityAt)}</span>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={Boolean(busyMap[`push_${item.member.uid}`])}
                              onClick={() =>
                                handleSendPush({
                                  broadcast: false,
                                  uid: item.member.uid,
                                  name: item.member.name
                                })
                              }
                            >
                              {busyMap[`push_${item.member.uid}`] ? '...' : '🔔 إرسال إشعار'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-soft btn-sm"
                              disabled={kickingUid === item.member.uid}
                              onClick={() => setConfirmKickMember(item.member)}
                            >
                              🚫 طرد / حذف
                            </button>
                            <button
                              type="button"
                              className="btn btn-soft btn-sm"
                              onClick={() => setSelectedLogsMember(item.member)}
                            >
                              📜 السجل
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Detailed Live Member Cards Grid */}
            <section className="members-grid" aria-label="بطاقات تفاصيل المشتركين">
              {filteredMembers.map((item) => {
                const {
                  member,
                  shortUid,
                  accessCode,
                  isDuplicateName,
                  habits,
                  progress,
                  points,
                  activePunishments,
                  leaderNotes,
                  expiredCount,
                  lastActivityText,
                  lastActivityAt
                } = item;

                return (
                  <article
                    key={member.uid}
                    className={`member-card ${expiredCount > 0 ? 'has-red-alert' : ''}`}
                  >
                    <div className="member-card-head">
                      <div className="member-identity">
                        <span className="user-avatar-badge" aria-hidden="true">
                          {(member.name || 'م').slice(0, 1)}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div className="member-name-inline">
                            <h2 className="member-name">{member.name}</h2>
                            <span className="uid-chip" dir="ltr">
                              #{shortUid}
                            </span>
                            {isDuplicateName && <span className="duplicate-chip">مكرر</span>}
                          </div>
                          <p className="member-email">
                            ⭐ {points} نقطة • {formatRelativeTimeAr(lastActivityAt, now)}
                          </p>
                        </div>
                      </div>

                      <span
                        className={`member-pct-pill ${progress.percentage === 100 ? 'is-full' : ''}`}
                      >
                        {progress.percentage}% ({progress.completed}/{progress.total})
                      </span>
                    </div>

                    {/* 4-Digit Personal Access Code Strip */}
                    <div className="leader-code-row">
                      <div className="leader-code-info">
                        <span>🔑 رمز الدخول:</span>
                        <strong className="leader-code-value" dir="ltr">
                          {accessCode || '----'}
                        </strong>
                      </div>
                      <div className="leader-code-actions">
                        {accessCode && (
                          <button
                            type="button"
                            className="btn btn-soft btn-sm"
                            onClick={() => handleCopyMemberCode(member.name, accessCode)}
                          >
                            📋 نسخ الرمز
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-soft btn-sm"
                          disabled={Boolean(busyMap[`regen_code_${member.uid}`])}
                          onClick={() => handleRegenerateCode(member)}
                        >
                          {busyMap[`regen_code_${member.uid}`]
                            ? '...'
                            : accessCode
                              ? '🔄 تغيير الرمز'
                              : '✨ توليد رمز'}
                        </button>
                      </div>
                    </div>

                    <div className="progress-track" style={{ height: '10px' }}>
                      <div className="progress-fill" style={{ width: `${progress.percentage}%` }} />
                    </div>

                    <div className="member-habits-grid">
                      {habits.map(({ habit, ev, completed, isRedAlert }) => {
                        const chipClass = [
                          'member-habit-chip',
                          completed ? 'chip-done' : '',
                          isRedAlert ? 'chip-alert' : '',
                          !completed && ev.phase === 'warning' ? 'chip-warning' : '',
                          ev.phase === 'sleeping' ? 'chip-sleeping' : ''
                        ]
                          .filter(Boolean)
                          .join(' ');

                        const stateBadge = completed
                          ? '✓ منجز'
                          : isRedAlert
                            ? '⚠️ تنبيه أحمر'
                            : ev.phase === 'warning'
                              ? '⏰ قارب الانتهاء'
                              : ev.phase === 'sleeping'
                                ? '🌙 نائمة'
                                : ev.phase === 'idle'
                                  ? '⏳ لم تبدأ'
                                  : '✨ جاري';

                        let detail = '';
                        if (habit.type === 'water') {
                          const cups = habit.cupsToday || 0;
                          const goal = habit.dailyGoal || 8;
                          detail = isRedAlert
                            ? `${cups}/${goal} أكواب • انتهت الساعة!`
                            : `${cups}/${goal} أكواب • متبقي ${formatCountdown(ev.remainingMs)}`;
                        } else if (habit.type === 'coffee') {
                          detail =
                            ev.phase === 'banned'
                              ? 'ممنوعة بعقوبة 3 أيام 🚫'
                              : completed
                                ? '1/1 تم أخذ كوب اليوم ☕'
                                : isRedAlert
                                  ? 'انتهى موعد القهوة دون تسجيل!'
                                  : `متبقي ${formatCountdown(ev.remainingMs)}`;
                        } else if (habit.type === 'study') {
                          detail = completed
                            ? `مكتمل (${habit.sessionsToday || 1} جلسة) 🎉`
                            : ev.phase === 'active'
                              ? `جلسة نشطة • متبقي ${formatCountdown(ev.remainingMs)}`
                              : isRedAlert
                                ? 'تم إيقاف الجلسة مبكراً!'
                                : 'لم تبدأ جلسة اليوم بعد';
                        } else if (habit.type === 'sleep') {
                          detail = completed
                            ? 'أتمّت 8 ساعات نوم بنجاح ☀️'
                            : ev.phase === 'sleeping'
                              ? `نائمة منذ ${formatDurationFromMs(ev.elapsedMs || 0)}`
                              : isRedAlert
                                ? 'تجاوزت موعد 1:30 ص أو استيقظت مبكراً!'
                                : `قبل النوم • متبقي ${formatCountdown(ev.remainingMs)}`;
                        } else {
                          detail = completed
                            ? 'تم الإنجاز ✓'
                            : isRedAlert
                              ? 'انتهى الوقت دون إنجاز!'
                              : `متبقي ${formatCountdown(ev.remainingMs)}`;
                        }

                        return (
                          <div key={habit.id} className={chipClass}>
                            <div className="member-habit-top">
                              <span className="member-habit-title">
                                <HabitIcon icon={habit.icon} size={15} />
                                <span>{habit.name}</span>
                              </span>
                              <span className="member-habit-state-icon">{stateBadge}</span>
                            </div>
                            <div className="member-habit-detail">{detail}</div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="member-activity-box">
                      <span
                        className="member-activity-text min-w-0 break-words"
                        title={lastActivityText}
                      >
                        ⚡ {lastActivityText}
                      </span>
                      <span className="member-activity-time">
                        {formatRelativeTimeAr(lastActivityAt, now)}
                      </span>
                    </div>

                    <div
                      className={`member-punishments-box ${activePunishments.length > 0 ? 'has-punishments' : ''}`}
                    >
                      <div className="member-box-head">
                        <span>🎀 سجل العقوبات النشطة ({activePunishments.length})</span>
                        {activePunishments.length > 0 && (
                          <button
                            type="button"
                            className="text-link-btn"
                            disabled={Boolean(busyMap[`${member.uid}_ALL`])}
                            onClick={() => handleClearPunishment(member.uid, 'ALL')}
                          >
                            تصفير الكل
                          </button>
                        )}
                      </div>

                      {activePunishments.length === 0 ? (
                        <p className="drawer-hint">لا توجد عقوبات نشطة على هذا المشترك ✨</p>
                      ) : (
                        activePunishments.map((pun) => (
                          <div key={pun.id} className="member-punishment-item">
                            <div className="min-w-0 break-words" style={{ flex: 1 }}>
                              <div>{pun.text}</div>
                              <div className="punishment-item-source">
                                السبب: {pun.habitName} • {formatClockTime(pun.createdAt)}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="btn btn-soft btn-sm"
                              disabled={Boolean(busyMap[`${member.uid}_${pun.id}`])}
                              onClick={() => handleClearPunishment(member.uid, pun.id)}
                            >
                              إزالة ✓
                            </button>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="member-punishments-box">
                      <div className="member-box-head">
                        <span>💌 ملاحظات الليدر ({leaderNotes.length})</span>
                      </div>

                      {leaderNotes.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                          {leaderNotes.slice(0, 2).map((note) => (
                            <div key={note.id} className="leader-note-bubble">
                              <span>{note.text}</span>
                              <span className="leader-note-time">
                                {formatRelativeTimeAr(note.createdAt, now)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      <form
                        className="member-note-form"
                        onSubmit={(e) => handleAddNote(e, member.uid)}
                      >
                        <input
                          type="text"
                          className="form-input"
                          placeholder="أضف ملاحظة تشجيعية أو تنبيه..."
                          maxLength={140}
                          value={noteDrafts[member.uid] || ''}
                          onChange={(e) =>
                            setNoteDrafts((prev) => ({ ...prev, [member.uid]: e.target.value }))
                          }
                        />
                        <button
                          type="submit"
                          className="btn btn-primary btn-sm"
                          disabled={
                            Boolean(busyMap[`note_${member.uid}`]) ||
                            !(noteDrafts[member.uid] || '').trim()
                          }
                        >
                          {busyMap[`note_${member.uid}`] ? '...' : 'إرسال'}
                        </button>
                      </form>
                      {noteStatusMap[member.uid] && (
                        <div className="drawer-hint" style={{ fontWeight: 700 }}>
                          {noteStatusMap[member.uid]}
                        </div>
                      )}
                    </div>

                    <div className="member-card-footer member-card-actions-grid">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={Boolean(busyMap[`push_${member.uid}`])}
                        onClick={() =>
                          handleSendPush({
                            broadcast: false,
                            uid: member.uid,
                            name: member.name
                          })
                        }
                      >
                        {busyMap[`push_${member.uid}`] ? 'جاري الإرسال...' : '🔔 إرسال إشعار'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-soft btn-sm"
                        disabled={kickingUid === member.uid}
                        onClick={() => setConfirmKickMember(member)}
                      >
                        🚫 طرد / حذف
                      </button>
                      <button
                        type="button"
                        className="btn btn-soft btn-sm"
                        onClick={() => setSelectedLogsMember(member)}
                      >
                        📜 السجل
                      </button>
                    </div>
                  </article>
                );
              })}
            </section>
          </>
        )}
      </main>

      {/* Member Full Activity Logs Modal */}
      {selectedLogsMember && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedLogsMember(null);
          }}
        >
          <div className="modal-card logs-modal-card">
            <div className="modal-header">
              <h2 className="modal-title">سجل نشاط {selectedLogsMember.name} 📜</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setSelectedLogsMember(null)}
                aria-label="إغلاق"
              >
                ✕
              </button>
            </div>
            <div className="modal-body">
              {loadingLogs ? (
                <p className="drawer-hint">جاري تحميل السجل اللحظي...</p>
              ) : memberLogs.length === 0 ? (
                <p className="drawer-hint">لا توجد سجلات نشاط مسجّلة لهذا المشترك بعد.</p>
              ) : (
                <div className="logs-modal-list">
                  {memberLogs.map((entry) => {
                    const isPunish =
                      entry.action.includes('punishment') ||
                      entry.action.includes('expired') ||
                      entry.action.includes('abort') ||
                      entry.action.includes('fail');
                    return (
                      <div key={entry.id} className={`log-row ${isPunish ? 'is-punish' : ''}`}>
                        <div className="log-message">{entry.message}</div>
                        <div className="log-time">{formatClockTime(entry.createdAtMs)}</div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setSelectedLogsMember(null)}
                >
                  إغلاق
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Kick / Delete Member Modal */}
      {confirmKickMember && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !kickingUid) setConfirmKickMember(null);
          }}
        >
          <div className="modal-card confirm-warning-card">
            <div className="modal-header confirm-warning-header">
              <h2 className="modal-title">تأكيد طرد وحذف المشترك ⚠️</h2>
              <button
                type="button"
                className="modal-close-btn"
                disabled={Boolean(kickingUid)}
                onClick={() => setConfirmKickMember(null)}
                aria-label="إغلاق"
              >
                ✕
              </button>
            </div>
            <div className="modal-body">
              <p className="confirm-warning-text">
                هل أنت متأكد من طرد وحذف المشترك{' '}
                <strong>
                  &quot;{confirmKickMember.name}&quot; (#{confirmKickMember.uid.slice(0, 6)})
                </strong>
                ؟
                <br />
                سيتم حذف سجل المشترك بالكامل من Firestore (<code>users/{confirmKickMember.uid}</code>)
                مع جميع الأيام والسجلات واشتراكات الإشعارات (<code>pushSubscriptions</code>) نهائياً.
              </p>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-soft"
                  disabled={Boolean(kickingUid)}
                  onClick={() => setConfirmKickMember(null)}
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  className="btn btn-danger-soft"
                  disabled={Boolean(kickingUid)}
                  onClick={handleConfirmKickMember}
                >
                  {kickingUid ? 'جاري الحذف...' : '🚫 تأكيد الطرد والحذف النهائي'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* iOS Home Screen Guide Modal for Leader */}
      {showLeaderIosGuide && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowLeaderIosGuide(false);
          }}
        >
          <div className="modal-card">
            <div className="modal-header">
              <h2 className="modal-title">تفعيل إشعارات الليدر على الآيفون 🔔</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setShowLeaderIosGuide(false)}
                aria-label="إغلاق"
              >
                ✕
              </button>
            </div>
            <div className="modal-body">
              <p className="confirm-warning-text">{IOS_PUSH_GUIDE_MESSAGE}</p>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setShowLeaderIosGuide(false)}
                >
                  حسناً، فهمت 👑
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Toasts */}
      <div className="toast-container" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
