'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { setSavedLastRoute } from './PwaRouteMemory';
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
  notifyLeader,
  registerImtinanServiceWorker,
  subscribeUserToWebPush
} from '@/lib/push-client';
import {
  TEN_MINUTES_MS,
  abortStudySession,
  applyDailyRollover,
  completeSleepGoal,
  completeStudySession,
  completeWaterCup,
  computeTargetFromTimeOfDay,
  createHabit,
  evaluateHabit,
  failSleepEarly,
  formatClockTime,
  formatCountdown,
  formatDurationFromMs,
  formatDurationLabel,
  formatRelativeTimeAr,
  formatTimeString,
  formatTimeStringShort,
  getDailyProgress,
  getLocalDateKey,
  loadLocalState,
  logDailyCoffee,
  markHabitDone,
  resetHabitCycle,
  resetWaterCycle,
  saveLocalState,
  startSleepDuration,
  startStudySession,
  updateHabitSchedule,
  type ActivityLogEntry,
  type Habit,
  type HabitEvaluation,
  type HabitIconKey,
  type ImtinanState
} from '@/lib/imtinan-logic';
import { HabitIcon, ICON_KEYS, ICON_META } from '@/lib/icons';
import {
  saveLocalMemberIdentity,
  subscribeTodayDayState,
  syncDayStateToCloud,
  upsertDirectMemberProfile,
  type LocalMemberIdentity
} from '@/lib/firestore-sync';

type PreExpiryReminderType = 'water' | 'coffee' | 'sleep';

interface PreExpiryReminderSpec {
  type: PreExpiryReminderType;
  habitId: string;
  cycleKey: string;
  title: string;
  body: string;
  tag: string;
}

interface ToastItem {
  id: string;
  message: string;
}

interface ConfirmWarningState {
  title: string;
  body: string;
  stayLabel: string;
  proceedLabel: string;
  onConfirm: () => void;
}

function getReminderStorageKey(uid: string, type: PreExpiryReminderType): string {
  return `imtinan_pre_expiry_warn_${uid}_${type}`;
}

function buildPreExpiryReminderSpec(
  habit: Habit,
  ev: HabitEvaluation,
  dateKey: string
): PreExpiryReminderSpec | null {
  if (ev.remainingMs <= 0) return null;

  const isWithinTenMin =
    (habit.totalDurationMs > TEN_MINUTES_MS && ev.remainingMs <= TEN_MINUTES_MS) ||
    ev.phase === 'warning';
  if (!isWithinTenMin) return null;

  if (habit.type === 'water') {
    const cycleKey = `water_${habit.cupsToday || 0}_${habit.targetTimestamp || 0}`;
    return {
      type: 'water',
      habitId: habit.id,
      cycleKey,
      title: '💧 تذكير بشرب الماء',
      body: 'باقي 10 دقائق على انتهاء وقت كوب الماء الحالي!',
      tag: `imtinan-water-10m-${habit.targetTimestamp || dateKey}`
    };
  }

  if (
    habit.type === 'coffee' &&
    !ev.isOutsideWindow &&
    habit.status !== 'completed' &&
    (habit.cupsToday || 0) < 1
  ) {
    const closeTime = habit.targetTime || '18:00';
    const closeLabel = formatTimeStringShort(closeTime);
    const windowEndTs = ev.windowEndTimestamp || habit.targetTimestamp || 0;
    const cycleKey = `coffee_${dateKey}_${closeTime}_${windowEndTs}`;
    return {
      type: 'coffee',
      habitId: habit.id,
      cycleKey,
      title: '☕ اقتراب وقت انتهاء القهوة',
      body: `باقي 10 دقائق على آخر موعد لشرب القهوة (${closeLabel})!`,
      tag: `imtinan-coffee-10m-${windowEndTs || dateKey}`
    };
  }

  if (habit.type === 'sleep' && habit.stage === 'bedtime' && habit.status === 'active') {
    const cycleKey = `sleep_${dateKey}_${habit.targetTime || '01:30'}_${habit.targetTimestamp || 0}`;
    return {
      type: 'sleep',
      habitId: habit.id,
      cycleKey,
      title: '🌙 اقتراب موعد النوم',
      body: 'باقي 10 دقائق على موعد النوم!',
      tag: `imtinan-sleep-10m-${habit.targetTimestamp || dateKey}`
    };
  }

  return null;
}

export function ImtinanTracker({
  member,
  onRename,
  onSwitchMember
}: {
  member: LocalMemberIdentity;
  onRename: (updated: LocalMemberIdentity) => void;
  onSwitchMember: () => void;
}) {
  const firebaseReady = isFirebaseConfigured();
  const uid = member.uid;
  const memberName = member.name;

  const [state, setState] = useState<ImtinanState>(() => loadLocalState(uid, Date.now()));
  const stateRef = useRef<ImtinanState>(state);
  stateRef.current = state;
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(member.name);

  const [now, setNow] = useState<number>(() => Date.now());
  const [syncStatus, setSyncStatus] = useState<'synced' | 'syncing' | 'error'>(
    firebaseReady ? 'syncing' : 'error'
  );
  const [syncError, setSyncError] = useState<{ code: string; message: string } | null>(
    firebaseReady
      ? null
      : {
          code: 'firebase/not-configured',
          message: 'لم يتم ضبط معرف مشروع Firebase (NEXT_PUBLIC_FIREBASE_PROJECT_ID).'
        }
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>('default');
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [isIosBrowserHint, setIsIosBrowserHint] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [showIosGuideModal, setShowIosGuideModal] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [dismissedBannerIds, setDismissedBannerIds] = useState<string[]>([]);

  // Modals & Drawers
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingHabit, setEditingHabit] = useState<Habit | null>(null);
  const [confirmWarning, setConfirmWarning] = useState<ConfirmWarningState | null>(null);

  // Edit Form State
  const [editName, setEditName] = useState('');
  const [editMode, setEditMode] = useState<'duration' | 'targetTime'>('duration');
  const [editHours, setEditHours] = useState(1);
  const [editMinutes, setEditMinutes] = useState(0);
  const [editStartTime, setEditStartTime] = useState('06:00');
  const [editTargetTime, setEditTargetTime] = useState('20:00');
  const [editWaterGoal, setEditWaterGoal] = useState(8);
  const [editSleepHours, setEditSleepHours] = useState(8);
  const [editSleepMinutes, setEditSleepMinutes] = useState(0);

  // Add Custom Section Form State
  const [newHabitName, setNewHabitName] = useState('');
  const [newHabitSubtitle, setNewHabitSubtitle] = useState('');
  const [newHabitIcon, setNewHabitIcon] = useState<HabitIconKey>('sparkles');
  const [newHabitHours, setNewHabitHours] = useState(0);
  const [newHabitMinutes, setNewHabitMinutes] = useState(30);

  const confettiCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastLocalWriteAtRef = useRef<number>(0);
  const sleepCelebratedRef = useRef<boolean>(false);
  const sentReminderCycleRef = useRef<Record<PreExpiryReminderType, string | null>>({
    water: null,
    coffee: null,
    sleep: null
  });
  const pushSubscribedRef = useRef<boolean>(false);
  pushSubscribedRef.current = pushSubscribed;

  const showToast = useCallback((message: string) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { id, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const handleCopyAccessCode = useCallback(async () => {
    const code = member.accessCode;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast(`تم نسخ رمز الدخول (${code}) — احتفظي به للعودة لحسابكِ 🔑✨`);
    } catch {
      showToast(`رمز الدخول الخاص بكِ هو: ${code} 🔑`);
    }
  }, [member.accessCode, showToast]);

  const playSoftChime = useCallback((type: 'warning' | 'celebrate' | 'test') => {
    if (!stateRef.current.settings.soundEnabled && type !== 'test') return;
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const nowSec = ctx.currentTime;
    const notes =
      type === 'celebrate'
        ? [523.25, 659.25, 783.99, 1046.5]
        : [587.33, 783.99, 880];

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, nowSec + idx * 0.13);

      gain.gain.setValueAtTime(0.0001, nowSec + idx * 0.13);
      gain.gain.exponentialRampToValueAtTime(0.11, nowSec + idx * 0.13 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, nowSec + idx * 0.13 + 0.45);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(nowSec + idx * 0.13);
      osc.stop(nowSec + idx * 0.13 + 0.48);
    });
  }, []);

  const launchConfetti = useCallback(() => {
    const canvas = confettiCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#E75480', '#FADADD', '#F472B6', '#FBBF24', '#34D399', '#FFFFFF'];
    const particles = Array.from({ length: 75 }, () => ({
      x: Math.random() * canvas.width,
      y: canvas.height * 0.25 + (Math.random() - 0.5) * 140,
      vx: (Math.random() - 0.5) * 9,
      vy: -Math.random() * 8 - 3,
      size: Math.random() * 7 + 5,
      color: colors[Math.floor(Math.random() * colors.length)],
      rotation: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 0.2,
      life: 1
    }));

    function frame() {
      if (!ctx || !canvas) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let alive = false;
      particles.forEach((p) => {
        if (p.life <= 0) return;
        alive = true;
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.26;
        p.rotation += p.rotSpeed;
        p.life -= 0.015;

        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
        ctx.restore();
      });
      if (alive) {
        requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }

    requestAnimationFrame(frame);
  }, []);

  const commitState = useCallback(
    (
      next: ImtinanState,
      logEntry?: Omit<ActivityLogEntry, 'createdAtMs'>,
      activityTextOverride?: string
    ) => {
      const ts = Date.now();
      const enriched: ImtinanState = {
        ...next,
        lastActivityText: activityTextOverride || logEntry?.message || next.lastActivityText,
        lastActivityAt: ts
      };

      stateRef.current = enriched;
      setState(enriched);
      saveLocalState(enriched, uid);

      if (firebaseReady && uid) {
        lastLocalWriteAtRef.current = ts;
        setSyncStatus('syncing');
        syncDayStateToCloud(uid, memberName, enriched, logEntry)
          .then(() => {
            setSyncError(null);
            setLastSyncedAt(Date.now());
            setSyncStatus('synced');
          })
          .catch((err) => {
            const parsed = formatFirestoreError(err);
            console.error('[Imtinan Firestore write error]', parsed, err);
            setSyncError(parsed);
            setSyncStatus('error');
          });
      }
    },
    [firebaseReady, uid, memberName]
  );

  const syncNow = useCallback(
    async (showFeedback: boolean = false) => {
      if (!firebaseReady || !uid) {
        const errObj = {
          code: 'firebase/not-configured',
          message: 'إعدادات Firebase غير مكتملة.'
        };
        setSyncError(errObj);
        setSyncStatus('error');
        return;
      }

      const ts = Date.now();
      lastLocalWriteAtRef.current = ts;
      setSyncStatus('syncing');
      try {
        await upsertDirectMemberProfile(member);
        await syncDayStateToCloud(uid, memberName, stateRef.current);
        setSyncError(null);
        setLastSyncedAt(Date.now());
        setSyncStatus('synced');
        if (showFeedback) {
          showToast(`تمت المزامنة مع Firestore (${firebaseConfig.projectId}) بنجاح ☁️✨`);
        }
      } catch (err) {
        const parsed = formatFirestoreError(err);
        console.error('[Imtinan Firestore syncNow error]', parsed, err);
        setSyncError(parsed);
        setSyncStatus('error');
        if (showFeedback) {
          showToast(`فشلت المزامنة (${parsed.code}): ${parsed.message}`);
        }
      }
    },
    [firebaseReady, uid, member, memberName, showToast]
  );

  // Real-time Firestore subscription + immediate initial sync on load
  const todayDateKey = state.lastActiveDate || getLocalDateKey(now);

  useEffect(() => {
    if (!uid) return;
    const localInitial = loadLocalState(uid, Date.now());
    stateRef.current = localInitial;
    setState(localInitial);

    if (!firebaseReady) {
      setSyncStatus('error');
      setSyncError({
        code: 'firebase/not-configured',
        message: 'لم يتم ضبط إعدادات Firebase.'
      });
      return;
    }

    let cancelled = false;
    setSyncStatus('syncing');

    (async () => {
      try {
        await upsertDirectMemberProfile(member);
        await syncDayStateToCloud(uid, memberName, stateRef.current, {
          action: 'session_sync',
          message: 'مزامنة تلقائية عند فتح التطبيق ☁️'
        });
        if (!cancelled) {
          setSyncError(null);
          setLastSyncedAt(Date.now());
          setSyncStatus('synced');
        }
      } catch (err) {
        if (!cancelled) {
          const parsed = formatFirestoreError(err);
          console.error('[Imtinan Firestore initial sync error]', parsed, err);
          setSyncError(parsed);
          setSyncStatus('error');
        }
      }
    })();

    const unsub = subscribeTodayDayState(
      uid,
      todayDateKey,
      (remoteState, remoteUpdatedAtMs) => {
        if (cancelled) return;
        if (!remoteState) {
          syncDayStateToCloud(uid, memberName, stateRef.current, {
            action: 'day_initialized',
            message: 'بدأ يومه اليومي في امتنان 🌸'
          })
            .then(() => {
              if (!cancelled) {
                setSyncError(null);
                setLastSyncedAt(Date.now());
                setSyncStatus('synced');
              }
            })
            .catch((err) => {
              if (!cancelled) {
                const parsed = formatFirestoreError(err);
                console.error('[Imtinan Firestore seed error]', parsed, err);
                setSyncError(parsed);
                setSyncStatus('error');
              }
            });
          return;
        }

        if (remoteUpdatedAtMs >= lastLocalWriteAtRef.current - 300) {
          stateRef.current = remoteState;
          setState(remoteState);
          saveLocalState(remoteState, uid);
        }
        setSyncError(null);
        setLastSyncedAt(Date.now());
        setSyncStatus('synced');
      },
      (err) => {
        if (cancelled) return;
        const parsed = formatFirestoreError(err);
        console.error('[Imtinan Firestore onSnapshot error]', parsed, err);
        setSyncError(parsed);
        setSyncStatus('error');
      }
    );

    const handleOnline = () => {
      syncNow(false);
    };
    window.addEventListener('online', handleOnline);

    return () => {
      cancelled = true;
      unsub();
      window.removeEventListener('online', handleOnline);
    };
  }, [firebaseReady, uid, memberName, member, todayDateKey, syncNow]);

  // PWA mode detection, Service Worker registration & existing Web Push subscription check
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const standalone = isStandalonePwa();
    const ios = isIosDevice();
    setIsStandalone(standalone);
    setIsIosBrowserHint(ios && !standalone);

    if (!('Notification' in window)) {
      setNotifPermission('unsupported');
    } else {
      setNotifPermission(Notification.permission);
    }

    registerImtinanServiceWorker().then(() => {
      getExistingPushSubscription().then((existingSub) => {
        if (existingSub) {
          setPushSubscribed(true);
          fetch('/api/push/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              uid,
              memberName,
              subscription: existingSub.toJSON(),
              userAgent: navigator.userAgent || ''
            })
          }).catch(() => {});
        }
      });
    });
  }, [uid, memberName]);

  const handleEnablePushNotifications = useCallback(async () => {
    if (pushBusy) return;
    if (isIosDevice() && !isStandalonePwa()) {
      setShowIosGuideModal(true);
      return;
    }
    setPushBusy(true);
    try {
      const result = await subscribeUserToWebPush({ uid, memberName });
      setNotifPermission(result.permission);
      if (result.needsIosHomeScreen) {
        setShowIosGuideModal(true);
        return;
      }
      if (result.ok) {
        setPushSubscribed(true);
      }
      showToast(result.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر تفعيل الإشعارات.';
      showToast(msg);
    } finally {
      setPushBusy(false);
    }
  }, [pushBusy, uid, memberName, showToast]);

  const showLocalSwOrBrowserNotification = useCallback(
    async (title: string, body: string, tag: string) => {
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      if (Notification.permission !== 'granted') return;

      try {
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.ready;
          if (reg && typeof reg.showNotification === 'function') {
            await reg.showNotification(title, {
              body,
              icon: '/assets/icon-192.png',
              badge: '/assets/icon-192.png',
              dir: 'rtl',
              lang: 'ar',
              tag,
              data: { url: '/' }
            });
            return;
          }
        }
      } catch {
        // Fall through to Notification constructor
      }

      try {
        new Notification(title, {
          body,
          icon: '/assets/icon-192.png',
          tag
        });
      } catch {
        // Ignore on browsers where Notification constructor is restricted (e.g. iOS Safari)
      }
    },
    []
  );

  const clearPreExpiryReminderFlag = useCallback(
    (type: PreExpiryReminderType | 'ALL') => {
      const types: PreExpiryReminderType[] =
        type === 'ALL' ? ['water', 'coffee', 'sleep'] : [type];
      types.forEach((t) => {
        sentReminderCycleRef.current[t] = null;
        if (typeof window !== 'undefined' && uid) {
          try {
            window.localStorage.removeItem(getReminderStorageKey(uid, t));
          } catch {
            // Ignore storage errors
          }
        }
      });
    },
    [uid]
  );

  const dispatchPreExpiryReminder = useCallback(
    (spec: PreExpiryReminderSpec) => {
      // 1. In-app warning banner + Toast + soft chime
      setDismissedBannerIds((prev) => prev.filter((id) => id !== spec.habitId));
      showToast(`${spec.title} — ${spec.body}`);
      playSoftChime('warning');

      // 2. Device notification via Web Push (/api/push/send) with SW/Browser fallback
      if (pushSubscribedRef.current && uid) {
        void fetch('/api/push/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            selfReminder: true,
            reminderType: spec.type,
            uid,
            title: spec.title,
            body: spec.body,
            url: '/',
            tag: spec.tag
          })
        })
          .then(async (res) => {
            const data = (await res.json().catch(() => ({}))) as { ok?: boolean; sent?: number };
            if (!res.ok || !data.ok || !data.sent) {
              await showLocalSwOrBrowserNotification(spec.title, spec.body, spec.tag);
            }
          })
          .catch(() => {
            void showLocalSwOrBrowserNotification(spec.title, spec.body, spec.tag);
          });
      } else {
        void showLocalSwOrBrowserNotification(spec.title, spec.body, spec.tag);
      }
    },
    [playSoftChime, showLocalSwOrBrowserNotification, showToast, uid]
  );

  /**
   * Unified 10-minute pre-expiry reminder monitor for Water, Coffee, and Sleep (Stage A).
   * Fires strictly ONCE per cycle using Ref + localStorage deduplication.
   */
  const checkPreExpiryReminders = useCallback(
    (habit: Habit, ev: HabitEvaluation, dateKey: string): boolean => {
      const spec = buildPreExpiryReminderSpec(habit, ev, dateKey);
      if (!spec) return false;
      if (habit.warningNotified) return false;

      let alreadySent = sentReminderCycleRef.current[spec.type] === spec.cycleKey;
      if (!alreadySent && typeof window !== 'undefined' && uid) {
        try {
          alreadySent =
            window.localStorage.getItem(getReminderStorageKey(uid, spec.type)) === spec.cycleKey;
        } catch {
          // Ignore storage errors
        }
      }

      if (!alreadySent) {
        sentReminderCycleRef.current[spec.type] = spec.cycleKey;
        if (typeof window !== 'undefined' && uid) {
          try {
            window.localStorage.setItem(getReminderStorageKey(uid, spec.type), spec.cycleKey);
          } catch {
            // Ignore storage errors
          }
        }
        dispatchPreExpiryReminder(spec);
      }

      return true;
    },
    [dispatchPreExpiryReminder, uid]
  );

  const sendCustomHabitWarning = useCallback(
    (habit: Habit) => {
      const body = `تنبيه من امتنان: اقترب وقت ${habit.name} من الانتهاء!`;
      void showLocalSwOrBrowserNotification('تنبيه من امتنان 🌸', body, `imtinan-warn-${habit.id}`);
    },
    [showLocalSwOrBrowserNotification]
  );

  const notifyLeaderHabitCompleted = useCallback(
    (habitName: string, details?: string) => {
      const suffix = details ? ` (${details})` : '';
      notifyLeader(
        '✅ إنجاز مهمة — امتنان',
        `✅ ${memberName} أنجز ${habitName}${suffix}`
      );
    },
    [memberName]
  );

  // Live 500ms tick loop for countdowns, auto-complete, unified 10m reminders, expiry & rollover
  useEffect(() => {
    const runTick = () => {
      const currentNow = Date.now();
      setNow(currentNow);

      const current = stateRef.current;
      const rolled = applyDailyRollover(current, currentNow);
      if (rolled !== current) {
        setDismissedBannerIds([]);
        clearPreExpiryReminderFlag('ALL');
        commitState(rolled, {
          action: 'daily_rollover',
          message: 'انتقال تلقائي ليوم جديد ✨'
        });
        return;
      }

      const dateKey = current.lastActiveDate || getLocalDateKey(currentNow);
      let mutated = false;
      let pointsEarned = 0;
      let logToWrite: Omit<ActivityLogEntry, 'createdAtMs'> | undefined;

      const nextHabits = current.habits.map((habit) => {
        const ev = evaluateHabit(habit, currentNow);

        // Study auto-complete when full hour ends
        if (habit.type === 'study' && ev.phase === 'auto_complete') {
          mutated = true;
          pointsEarned += 30;
          const completed = completeStudySession(habit, currentNow);
          logToWrite = {
            action: 'study_complete',
            habitId: habit.id,
            habitName: habit.name,
            message: 'أتمّت جلسة المذاكرة الكاملة بنجاح (+30 نقطة) 🎉📚'
          };
          playSoftChime('celebrate');
          launchConfetti();
          showToast('أحسنتِ! أتممتِ جلسة المذاكرة الكاملة (+30 نقطة) 🎉📚');
          notifyLeaderHabitCompleted(habit.name, 'جلسة كاملة');
          return completed;
        }

        // Sleep reached 8 hours celebration
        if (habit.type === 'sleep' && ev.phase === 'sleeping' && ev.goalReached && !sleepCelebratedRef.current) {
          sleepCelebratedRef.current = true;
          playSoftChime('celebrate');
        }

        // Water expiry -> restart hourly cycle cleanly (no punishment)
        if (habit.type === 'water' && ev.phase === 'expired') {
          mutated = true;
          clearPreExpiryReminderFlag('water');
          const restarted = resetWaterCycle(habit, currentNow);
          logToWrite = {
            action: 'habit_expired',
            habitId: habit.id,
            habitName: habit.name,
            message: 'انتهت ساعة الماء وبدأت دورة جديدة ⏰'
          };
          showToast('انتهت ساعة الماء الحالية — بدأت ساعة جديدة لكوبكِ القادم 💧');
          return restarted;
        }

        // Coffee window reopening at 06:00 AM -> restore active status cleanly
        if (habit.type === 'coffee' && !ev.isOutsideWindow && habit.status === 'expired') {
          mutated = true;
          clearPreExpiryReminderFlag('coffee');
          const reopenedHabit: Habit = {
            ...habit,
            status: 'active',
            warningNotified: false
          };
          return reopenedHabit;
        }

        // Coffee, Sleep Stage A, Custom expiry -> simple late/expired status (no punishment)
        if (ev.phase === 'expired' && habit.status !== 'expired') {
          mutated = true;
          if (habit.type === 'coffee' || habit.type === 'sleep') {
            clearPreExpiryReminderFlag(habit.type);
          }
          const reason =
            habit.type === 'sleep'
              ? `تجاوزتِ موعد النوم (${formatTimeString(habit.targetTime || '01:30')}) ⏰`
              : habit.type === 'coffee'
                ? `انتهى وقت القهوة لليوم — يفتح الساعة ${formatTimeStringShort(habit.startTime || '06:00')} ⏰`
                : `انتهى وقت "${habit.name}" ⏰`;

          const expiredHabit: Habit = {
            ...habit,
            status: 'expired',
            stage: habit.type === 'sleep' ? 'expired' : habit.stage
          };
          logToWrite = {
            action: 'habit_expired',
            habitId: habit.id,
            habitName: habit.name,
            message: reason
          };
          return expiredHabit;
        }

        // Unified 10-minute pre-expiry reminders for Water, Coffee, and Sleep
        if (habit.type === 'water' || habit.type === 'coffee' || habit.type === 'sleep') {
          const triggered = checkPreExpiryReminders(habit, ev, dateKey);
          if (triggered) {
            mutated = true;
            return { ...habit, warningNotified: true };
          }
          return habit;
        }

        // Custom habit warning
        if (ev.phase === 'warning' && !habit.warningNotified) {
          mutated = true;
          setDismissedBannerIds((prev) => prev.filter((id) => id !== habit.id));
          sendCustomHabitWarning(habit);
          playSoftChime('warning');
          return { ...habit, warningNotified: true };
        }

        return habit;
      });

      if (mutated) {
        commitState(
          { ...current, habits: nextHabits, points: (current.points || 0) + pointsEarned },
          logToWrite
        );
      }
    };

    const intervalId = setInterval(runTick, 500);
    const onVisibility = () => {
      if (!document.hidden) runTick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    checkPreExpiryReminders,
    clearPreExpiryReminderFlag,
    commitState,
    launchConfetti,
    notifyLeaderHabitCompleted,
    playSoftChime,
    sendCustomHabitWarning,
    showToast
  ]);

  // Habit Card Actions
  const handleHabitAction = useCallback(
    (action: string, habit: Habit) => {
      const current = stateRef.current;
      const idx = current.habits.findIndex((h) => h.id === habit.id);
      if (idx === -1) return;
      const currentNow = Date.now();

      const replaceHabit = (
        updated: Habit,
        logEntry: Omit<ActivityLogEntry, 'createdAtMs'>,
        pointsDelta: number = 0
      ) => {
        const nextHabits = current.habits.slice();
        nextHabits[idx] = updated;
        setDismissedBannerIds((prev) => prev.filter((id) => id !== habit.id));
        commitState(
          {
            ...current,
            habits: nextHabits,
            points: Math.max(0, (current.points || 0) + pointsDelta)
          },
          logEntry
        );
      };

      if (action === 'water-cup') {
        clearPreExpiryReminderFlag('water');
        const updated = completeWaterCup(habit, currentNow);
        const goal = updated.dailyGoal || 8;
        replaceHabit(
          updated,
          {
            action: 'water_cup',
            habitId: habit.id,
            habitName: habit.name,
            message: `شربت كوب ماء (${updated.cupsToday}/${goal}) (+10 نقاط) 💧`
          },
          10
        );
        playSoftChime('celebrate');
        notifyLeaderHabitCompleted(habit.name, `${updated.cupsToday}/${goal} أكواب`);
        if ((updated.cupsToday || 0) >= goal) {
          launchConfetti();
          showToast(`رائعة! أكملتِ هدف الماء اليومي (${updated.cupsToday}/${goal}) (+10 نقاط) 💧🎉`);
        } else {
          showToast(`تم تسجيل كوب ماء (${updated.cupsToday}/${goal}) (+10 نقاط) 💧`);
        }
        return;
      }

      if (action === 'coffee-done') {
        const res = logDailyCoffee(habit, currentNow);
        if (!res.ok) {
          showToast(
            res.reason === 'outside_window'
              ? `انتهى وقت القهوة لليوم — يفتح الساعة ${formatTimeStringShort(habit.startTime || '06:00')} صباحاً ☕`
              : 'تنبيه: يُسمح بكوب قهوة واحد فقط في اليوم! ☕'
          );
          return;
        }
        clearPreExpiryReminderFlag('coffee');
        replaceHabit(
          res.habit,
          {
            action: 'coffee_done',
            habitId: habit.id,
            habitName: habit.name,
            message: 'تم تسجيل كوب القهوة اليومي (1/1) (+15 نقطة) ☕✨'
          },
          15
        );
        playSoftChime('celebrate');
        launchConfetti();
        showToast('بالعافية! تم أخذ جرعة القهوة اليومية (+15 نقطة) ☕✨');
        notifyLeaderHabitCompleted(habit.name, '1/1 كوب اليوم');
        return;
      }

      if (action === 'coffee-extra-warn') {
        showToast('تنبيه: يُسمح بكوب قهوة واحد فقط في اليوم! تم أخذ جرعتكِ اليومية ☕');
        return;
      }

      if (action === 'study-start') {
        const started = startStudySession(habit, currentNow);
        replaceHabit(started, {
          action: 'study_start',
          habitId: habit.id,
          habitName: habit.name,
          message: `بدأت جلسة مذاكرة لمدة ${formatDurationLabel(habit.durationHours, habit.durationMinutes)} 📚`
        });
        showToast('بدأت جلسة المذاكرة! بالتوفيق والتركيز 📚✨');
        notifyLeader('📚 بدء مذاكرة', `${memberName} بدأ جلسة مذاكرة`);
        return;
      }

      if (action === 'study-done') {
        const ev = evaluateHabit(habit, currentNow);
        if (!ev.canCompleteNow) {
          showToast('لا يمكن إتمام المذاكرة قبل انتهاء الوقت الكامل 🔒');
          return;
        }
        const completed = completeStudySession(habit, currentNow);
        replaceHabit(
          completed,
          {
            action: 'study_complete',
            habitId: habit.id,
            habitName: habit.name,
            message: 'أتمّت جلسة المذاكرة بنجاح (+30 نقطة) 🎉📚'
          },
          30
        );
        playSoftChime('celebrate');
        launchConfetti();
        showToast('مبارك! أتممتِ جلسة المذاكرة بنجاح (+30 نقطة) 🎉📚');
        notifyLeaderHabitCompleted(habit.name, 'جلسة كاملة');
        return;
      }

      if (action === 'study-abort') {
        setConfirmWarning({
          title: 'تنبيه: إيقاف جلسة المذاكرة مبكراً ⚠️',
          body: 'لم يكتمل وقت جلسة المذاكرة بعد. هل أنتِ متأكدة من رغبتكِ في إيقاف الجلسة الآن؟',
          stayLabel: 'العودة للمذاكرة 💪',
          proceedLabel: 'تأكيد إيقاف الجلسة',
          onConfirm: () => {
            const aborted = abortStudySession(habit);
            replaceHabit(aborted, {
              action: 'study_abort',
              habitId: habit.id,
              habitName: habit.name,
              message: 'أوقفت جلسة المذاكرة قبل انتهاء الوقت الكامل ⚠️'
            });
            showToast('تم إيقاف جلسة المذاكرة — يمكنكِ بدء جلسة جديدة في أي وقت 📚');
          }
        });
        return;
      }

      if (action === 'sleep-start') {
        sleepCelebratedRef.current = false;
        clearPreExpiryReminderFlag('sleep');
        const sleeping = startSleepDuration(habit, currentNow);
        replaceHabit(sleeping, {
          action: 'sleep_start',
          habitId: habit.id,
          habitName: habit.name,
          message: `بدأت النوم 🌙 (الهدف ${habit.minSleepHours || 8} ساعات)`
        });
        playSoftChime('celebrate');
        showToast(`تصبحين على خير 🌙 تم بدء عداد الـ ${habit.minSleepHours || 8} ساعات نوم`);
        notifyLeader('😴 بدء النوم', `${memberName} بدأ النوم`);
        return;
      }

      if (action === 'sleep-wakeup') {
        const ev = evaluateHabit(habit, currentNow);
        if (ev.goalReached) {
          const completed = completeSleepGoal(habit, currentNow);
          replaceHabit(
            completed,
            {
              action: 'sleep_complete',
              habitId: habit.id,
              habitName: habit.name,
              message: 'أتمّت ساعات النوم الصحية واستيقظت بنشاط (+30 نقطة) ☀️🌸'
            },
            30
          );
          playSoftChime('celebrate');
          launchConfetti();
          showToast('صباح الخير! أتممتِ ساعات النوم الصحية بنجاح (+30 نقطة) ☀️🌸');
          notifyLeaderHabitCompleted(habit.name, `${habit.minSleepHours || 8} ساعات`);
          return;
        }
        setConfirmWarning({
          title: 'تنبيه: النوم أقل من 8 ساعات ⚠️',
          body: `لم تكملي مدة النوم المطلوبة بعد (متبقي ${formatCountdown(ev.remainingMs)}). هل أنتِ متأكدة من إنهاء النوم الآن؟`,
          stayLabel: 'العودة للنوم 🌙',
          proceedLabel: 'تأكيد الاستيقاظ الآن',
          onConfirm: () => {
            const failed = failSleepEarly(habit);
            replaceHabit(failed, {
              action: 'sleep_fail',
              habitId: habit.id,
              habitName: habit.name,
              message: 'الاستيقاظ قبل إتمام الحد الأدنى للنوم (8 ساعات) ⚠️'
            });
            showToast('تم تسجيل الاستيقاظ المبكر — نتمنى لكِ يوماً لطيفاً ☀️');
          }
        });
        return;
      }

      if (action === 'custom-done') {
        if (habit.status === 'completed' || habit.status === 'expired') return;
        const done = markHabitDone(habit, currentNow);
        replaceHabit(
          done,
          {
            action: 'custom_done',
            habitId: habit.id,
            habitName: habit.name,
            message: `أتمّت مهمة "${habit.name}" بنجاح (+15 نقطة) 🌸`
          },
          15
        );
        playSoftChime('celebrate');
        launchConfetti();
        showToast(`أحسنتِ! تم إنجاز "${habit.name}" (+15 نقطة) 🌸`);
        notifyLeaderHabitCompleted(habit.name);
        return;
      }

      if (action === 'reset') {
        if (habit.type === 'water' || habit.type === 'coffee' || habit.type === 'sleep') {
          clearPreExpiryReminderFlag(habit.type);
        }
        const fresh = resetHabitCycle(habit, currentNow);
        replaceHabit(fresh, {
          action: 'habit_reset',
          habitId: habit.id,
          habitName: habit.name,
          message: `أعادت ضبط مؤقت "${habit.name}" ✨`
        });
        showToast(`تم إعادة ضبط "${habit.name}" ✨`);
        return;
      }

      if (action === 'edit') {
        setEditingHabit(habit);
        setEditName(habit.name);
        setEditMode(habit.mode === 'targetTime' ? 'targetTime' : 'duration');
        setEditHours(habit.durationHours ?? 1);
        setEditMinutes(habit.durationMinutes ?? 0);
        setEditStartTime(habit.startTime || '06:00');
        setEditTargetTime(habit.targetTime || (habit.type === 'sleep' ? '01:30' : '18:00'));
        setEditWaterGoal(habit.dailyGoal || 8);
        setEditSleepHours(habit.minSleepHours ?? 8);
        setEditSleepMinutes(habit.minSleepMinutes ?? 0);
        return;
      }

      if (action === 'delete' && !habit.isCore) {
        const nextHabits = current.habits.filter((h) => h.id !== habit.id);
        commitState(
          { ...current, habits: nextHabits },
          {
            action: 'habit_deleted',
            habitId: habit.id,
            habitName: habit.name,
            message: `حذفت قسم "${habit.name}"`
          }
        );
        showToast(`تم حذف قسم "${habit.name}"`);
      }
    },
    [
      clearPreExpiryReminderFlag,
      commitState,
      launchConfetti,
      memberName,
      notifyLeaderHabitCompleted,
      playSoftChime,
      showToast
    ]
  );

  // Submit Edit Schedule
  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingHabit) return;
    const trimmedName = editName.trim();
    if (!trimmedName) return;

    const hours = Math.max(0, Math.min(23, Number(editHours) || 0));
    let minutes = Math.max(0, Math.min(59, Number(editMinutes) || 0));
    if (hours === 0 && minutes === 0) minutes = 1;

    const updates: Partial<Habit> = { name: trimmedName };
    if (editingHabit.type === 'water') {
      updates.durationHours = hours;
      updates.durationMinutes = minutes;
      updates.dailyGoal = Math.max(1, Math.min(20, Number(editWaterGoal) || 8));
      clearPreExpiryReminderFlag('water');
    } else if (editingHabit.type === 'coffee') {
      updates.startTime = editStartTime || '06:00';
      updates.targetTime = editTargetTime || '18:00';
      updates.subtitle = `كوب واحد يومياً (${formatTimeStringShort(updates.startTime)} – ${formatTimeStringShort(updates.targetTime)})`;
      clearPreExpiryReminderFlag('coffee');
    } else if (editingHabit.type === 'study') {
      updates.durationHours = hours;
      updates.durationMinutes = minutes;
    } else if (editingHabit.type === 'sleep') {
      updates.targetTime = editTargetTime || '01:30';
      updates.minSleepHours = Math.max(1, Math.min(16, Number(editSleepHours) || 8));
      updates.minSleepMinutes = Math.max(0, Math.min(59, Number(editSleepMinutes) || 0));
      clearPreExpiryReminderFlag('sleep');
    } else {
      updates.mode = editMode;
      updates.durationHours = hours;
      updates.durationMinutes = minutes;
      updates.targetTime = editTargetTime || '20:00';
    }

    const nextHabits = state.habits.map((h) =>
      h.id === editingHabit.id ? updateHabitSchedule(h, updates, Date.now()) : h
    );
    setDismissedBannerIds((prev) => prev.filter((id) => id !== editingHabit.id));
    commitState(
      { ...state, habits: nextHabits },
      {
        action: 'schedule_updated',
        habitId: editingHabit.id,
        habitName: trimmedName,
        message: `عدّلت جدول "${trimmedName}" ✨`
      }
    );
    setEditingHabit(null);
    showToast(`تم تحديث إعدادات "${trimmedName}" ✨`);
  };

  // Submit Add Custom Habit
  const handleAddHabitSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newHabitName.trim();
    if (!trimmed) return;

    const hours = Math.max(0, Math.min(23, Number(newHabitHours) || 0));
    let minutes = Math.max(0, Math.min(59, Number(newHabitMinutes) || 0));
    if (hours === 0 && minutes === 0) minutes = 15;

    const created = createHabit(
      {
        id: 'custom_' + Date.now(),
        type: 'custom',
        name: trimmed,
        subtitle: newHabitSubtitle.trim() || 'عادة يومية مخصصة',
        icon: newHabitIcon,
        isCore: false,
        mode: 'duration',
        durationHours: hours,
        durationMinutes: minutes
      },
      Date.now()
    );

    commitState(
      { ...state, habits: [...state.habits, created] },
      {
        action: 'habit_added',
        habitId: created.id,
        habitName: created.name,
        message: `أضافت قسماً جديداً: "${created.name}" 🌸`
      }
    );
    setIsAddModalOpen(false);
    setNewHabitName('');
    setNewHabitSubtitle('');
    setNewHabitHours(0);
    setNewHabitMinutes(30);
    setNewHabitIcon('sparkles');
    showToast(`تمت إضافة قسم "${trimmed}" بنجاح 🌸`);
  };

  // Derived UI Values
  const stats = useMemo(() => getDailyProgress(state.habits), [state.habits]);

  const todayFormatted = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('ar-SA', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      }).format(new Date(now));
    } catch {
      return getLocalDateKey(now);
    }
  }, [now]);

  const warningHabits = useMemo(
    () =>
      state.habits.filter((h) => {
        const ev = evaluateHabit(h, now);
        return ev.phase === 'warning' && !dismissedBannerIds.includes(h.id);
      }),
    [state, now, dismissedBannerIds]
  );

  const targetTimePreview = useMemo(() => {
    if (!editingHabit) return '';
    const res = computeTargetFromTimeOfDay(editTargetTime || '20:00', now);
    const isTomorrow = getLocalDateKey(res.targetTimestamp) !== getLocalDateKey(now);
    return `سيتم ضبط الموعد للساعة ${formatClockTime(res.targetTimestamp)} (${isTomorrow ? 'غداً' : 'اليوم'}) — متبقي ${formatCountdown(res.totalDurationMs)}`;
  }, [editingHabit, editTargetTime, now]);

  const motivationText =
    stats.total > 0 && stats.completed === stats.total
      ? 'ما شاء الله! أنجزتِ كل مهامكِ اليوم 🎉✨'
      : stats.completed > 0
        ? 'استمري يا جميلة، اقتربتِ من إتمام يومكِ 🌸'
        : 'خطوة جميلة تصنع يومكِ ✨';

  const getWarningBannerText = () => {
    if (warningHabits.length === 1) {
      const h = warningHabits[0];
      if (h.type === 'water') {
        return '💧 تذكير بشرب الماء: باقي 10 دقائق على انتهاء وقت كوب الماء الحالي!';
      }
      if (h.type === 'coffee') {
        return `☕ اقتراب وقت انتهاء القهوة: باقي 10 دقائق على آخر موعد لشرب القهوة (${formatTimeStringShort(h.targetTime || '18:00')})!`;
      }
      if (h.type === 'sleep') {
        return '🌙 اقتراب موعد النوم: باقي 10 دقائق على موعد النوم!';
      }
      return `تنبيه من امتنان: اقترب وقت ${h.name} من الانتهاء!`;
    }
    return `تنبيه من امتنان: اقترب وقت ${warningHabits.map((w) => w.name).join(' و ')} من الانتهاء!`;
  };

  return (
    <>
      <canvas ref={confettiCanvasRef} className="confetti-canvas" aria-hidden="true" />

      <div className="app-shell">
        <header className="app-header">
          {/* Member Account & Cloud Sync Bar */}
          <div className="user-bar">
            <div className="user-bar-info">
              <span className="user-avatar-badge" aria-hidden="true">
                {(memberName || 'م').slice(0, 1)}
              </span>
              {isRenaming ? (
                <form
                  style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = renameDraft.trim() || memberName;
                    const updatedIdentity: LocalMemberIdentity = {
                      ...member,
                      name: trimmed
                    };
                    saveLocalMemberIdentity(updatedIdentity);
                    onRename(updatedIdentity);
                    upsertDirectMemberProfile(updatedIdentity).catch(() => {});
                    setIsRenaming(false);
                    showToast(`تم تحديث الاسم إلى "${trimmed}" ✨`);
                  }}
                >
                  <input
                    type="text"
                    className="form-input"
                    style={{ padding: '0.3rem 0.65rem', width: '150px', fontSize: '0.85rem' }}
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    maxLength={40}
                    autoFocus
                  />
                  <button type="submit" className="btn btn-primary btn-sm">
                    حفظ
                  </button>
                  <button
                    type="button"
                    className="btn btn-soft btn-sm"
                    onClick={() => setIsRenaming(false)}
                  >
                    إلغاء
                  </button>
                </form>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <div className="user-greeting">أهلاً {memberName} 🌸</div>
                  <button
                    type="button"
                    className="text-link-btn"
                    onClick={() => {
                      setRenameDraft(memberName);
                      setIsRenaming(true);
                    }}
                  >
                    تعديل الاسم
                  </button>
                </div>
              )}

              <span className="role-badge is-leader">⭐ {state.points || 0} نقطة</span>
              {member.accessCode && (
                <span
                  className="access-code-pill"
                  title="احتفظي بالرمز للعودة لحسابك لو خرجتِ بالخطأ"
                >
                  <span>🔑 رمزك:</span>
                  <strong dir="ltr">{member.accessCode}</strong>
                  <button
                    type="button"
                    className="code-copy-mini-btn"
                    onClick={handleCopyAccessCode}
                  >
                    نسخ
                  </button>
                </span>
              )}
              <span
                className={`sync-pill ${syncStatus === 'error' ? 'offline' : syncStatus}`}
                title={
                  lastSyncedAt
                    ? `آخر مزامنة (${firebaseConfig.projectId}): ${formatClockTime(lastSyncedAt)}`
                    : `مشروع Firestore: ${firebaseConfig.projectId}`
                }
              >
                <span className="sync-dot" aria-hidden="true" />
                {syncStatus === 'synced'
                  ? `متصل سحابياً (${firebaseConfig.projectId}) ☁️`
                  : syncStatus === 'syncing'
                    ? 'جاري المزامنة...'
                    : `خطأ مزامنة (${syncError?.code || 'offline'})`}
              </span>
              <button
                type="button"
                className="sync-retry-btn"
                disabled={syncStatus === 'syncing'}
                onClick={() => syncNow(true)}
              >
                {syncStatus === 'syncing' ? 'جاري المزامنة...' : '↻ إعادة مزامنة الآن'}
              </button>
            </div>

            <div className="user-bar-actions">
              <Link
                href="/leader"
                className="leader-nav-link secondary-link"
                onClick={() => setSavedLastRoute('/leader')}
              >
                <span>👑</span>
                <span>لوحة الليدر</span>
              </Link>
              <button type="button" className="pill-btn" onClick={onSwitchMember}>
                تبديل المستخدم
              </button>
            </div>
          </div>

          {/* Firestore Sync Error Banner */}
          {syncError && (
            <div className="sync-error-banner" role="alert">
              <div className="sync-error-details">
                <strong>
                  ⚠️ فشل الحفظ في Firestore (المشروع: <code>{firebaseConfig.projectId}</code>)
                </strong>
                <div className="sync-error-code" dir="ltr">
                  <code>{syncError.code}</code> — {syncError.message}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-danger-soft btn-sm"
                disabled={syncStatus === 'syncing'}
                onClick={() => syncNow(true)}
              >
                ↻ إعادة مزامنة الآن
              </button>
            </div>
          )}

          {/* iOS Safari Browser Hint */}
          {isIosBrowserHint && (
            <div className="ios-pwa-hint" role="note">
              <span aria-hidden="true">📲</span>
              <span>
                لتصلك الإشعارات، أضف التطبيق للشاشة الرئيسية (مشاركة ← إضافة إلى الصفحة الرئيسية)
              </span>
            </div>
          )}

          {/* Standalone PWA Prominent Push Activation Banner */}
          {isStandalone && !pushSubscribed && notifPermission !== 'unsupported' && (
            <div className="pwa-push-banner" role="region" aria-label="تفعيل الإشعارات الفورية">
              <div className="pwa-push-text">
                <strong>🔔 فعّلي الإشعارات الفورية على جهازكِ</strong>
                <span>ليصلك تذكير الماء والقهوة والنوم قبل انتهاء الوقت بـ 10 دقائق ✨</span>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={pushBusy}
                onClick={handleEnablePushNotifications}
              >
                {pushBusy ? 'جاري التفعيل...' : 'تفعيل الإشعارات 🔔'}
              </button>
            </div>
          )}

          {/* Brand & Controls Header */}
          <div className="header-top">
            <div className="brand-group">
              <div className="brand-emblem">
                <img src="/assets/icon.svg" alt="أيقونة امتنان" className="brand-icon-img" />
              </div>
              <div className="brand-text">
                <div className="title-row">
                  <h1 className="app-title">امتنان</h1>
                  <span className="sparkle-pill">يومكِ المشرق ✨</span>
                </div>
                <p className="today-date">{todayFormatted}</p>
              </div>
            </div>

            <div className="header-actions">
              <button
                type="button"
                className={`pill-btn ${pushSubscribed ? 'notif-granted' : ''}`}
                disabled={pushBusy}
                onClick={handleEnablePushNotifications}
              >
                <span className="pill-icon" aria-hidden="true">
                  🔔
                </span>
                <span>
                  {pushBusy
                    ? 'جاري التفعيل...'
                    : pushSubscribed
                      ? 'الإشعارات مفعّلة ✓'
                      : 'تفعيل الإشعارات'}
                </span>
              </button>

              <button
                type="button"
                className="icon-pill-btn"
                title={state.settings.soundEnabled ? 'كتم صوت التنبيه' : 'تفعيل صوت التنبيه'}
                aria-label="صوت التنبيه"
                onClick={() => {
                  const nextSound = !state.settings.soundEnabled;
                  commitState({
                    ...state,
                    settings: { ...state.settings, soundEnabled: nextSound }
                  });
                  if (nextSound) playSoftChime('test');
                }}
              >
                <span aria-hidden="true">{state.settings.soundEnabled ? '🔊' : '🔇'}</span>
              </button>

              <button
                type="button"
                className="pill-btn pill-btn-outline"
                onClick={() => setIsDrawerOpen(true)}
              >
                <span aria-hidden="true">⚙️</span>
                <span>الإعدادات</span>
              </button>

              <button
                type="button"
                className="pill-btn pill-btn-primary"
                onClick={() => setIsAddModalOpen(true)}
              >
                <span aria-hidden="true">+</span>
                <span>إضافة قسم جديد</span>
              </button>
            </div>
          </div>

          {/* Daily Live Progress Bar */}
          <section className="progress-card" aria-label="التقدم اليومي">
            <div className="progress-meta">
              <div className="progress-title-wrap">
                <span className="progress-heading">إنجازكِ اليومي</span>
                <span className="progress-motivation">{motivationText}</span>
              </div>
              <div className="progress-numbers">
                <span className="progress-count">
                  {stats.completed} من {stats.total} مهام مكتملة
                </span>
                <span className="progress-percent">{stats.percentage}%</span>
              </div>
            </div>
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={stats.percentage}
            >
              <div className="progress-fill" style={{ width: `${stats.percentage}%` }}>
                <span className="progress-shimmer" />
              </div>
            </div>
          </section>
        </header>

        {/* Urgent Warning Banner (10 minutes before Water / Coffee / Sleep) */}
        {warningHabits.length > 0 && (
          <div className="warning-banner" role="alert" aria-live="polite">
            <div className="warning-banner-content">
              <span className="warning-banner-icon" aria-hidden="true">
                ⏰
              </span>
              <div className="warning-banner-text">{getWarningBannerText()}</div>
            </div>
            <button
              type="button"
              className="banner-dismiss-btn"
              onClick={() =>
                setDismissedBannerIds((prev) => [
                  ...new Set([...prev, ...warningHabits.map((w) => w.id)])
                ])
              }
            >
              إخفاء
            </button>
          </div>
        )}

        {/* Leader Notes Strip */}
        {state.leaderNotes && state.leaderNotes.length > 0 && (
          <section className="leader-notes-strip" aria-label="ملاحظات الليدر">
            <div className="leader-notes-head">
              <span>💌 ملاحظات الليدر لكِ اليوم</span>
              <span className="mini-pill">{state.leaderNotes.length}</span>
            </div>
            {state.leaderNotes.slice(0, 3).map((note) => (
              <div key={note.id} className="leader-note-bubble">
                <span>
                  <strong>{note.authorName}:</strong> {note.text}
                </span>
                <span className="leader-note-time">{formatRelativeTimeAr(note.createdAt, now)}</span>
              </div>
            ))}
          </section>
        )}

        {/* Core & Custom Habit Cards Grid */}
        <main>
          <section className="habits-grid" aria-label="أقسام العادات اليومية">
            {state.habits.map((habit) => {
              const ev = evaluateHabit(habit, now);
              return (
                <HabitCard
                  key={habit.id}
                  habit={habit}
                  evalState={ev}
                  now={now}
                  onAction={handleHabitAction}
                />
              );
            })}
          </section>
        </main>

        <footer className="app-footer">
          <p>صُمّم بحب ليومٍ مليء بالامتنان والإنجاز 🌸</p>
        </footer>
      </div>

      {/* Edit Schedule Modal */}
      {editingHabit && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingHabit(null);
          }}
        >
          <div className="modal-card">
            <div className="modal-header">
              <h2 className="modal-title">ضبط وقت القسم</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setEditingHabit(null)}
                aria-label="إغلاق"
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleEditSubmit} className="modal-body">
              <div className="form-group">
                <label htmlFor="editHabitName" className="form-label">
                  اسم القسم
                </label>
                <input
                  id="editHabitName"
                  type="text"
                  className="form-input"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  required
                  maxLength={30}
                />
              </div>

              {editingHabit.type === 'custom' && (
                <div className="form-group">
                  <label className="form-label">طريقة ضبط المؤقت</label>
                  <div className="mode-tabs" role="tablist">
                    <button
                      type="button"
                      className={`mode-tab ${editMode === 'duration' ? 'active' : ''}`}
                      onClick={() => setEditMode('duration')}
                    >
                      مدة العد التنازلي
                    </button>
                    <button
                      type="button"
                      className={`mode-tab ${editMode === 'targetTime' ? 'active' : ''}`}
                      onClick={() => setEditMode('targetTime')}
                    >
                      وقت محدد (ساعة:دقيقة)
                    </button>
                  </div>
                </div>
              )}

              {(editingHabit.type === 'water' ||
                editingHabit.type === 'study' ||
                (editingHabit.type === 'custom' && editMode === 'duration')) && (
                <div className="schedule-panel">
                  <label className="form-label">
                    {editingHabit.type === 'water'
                      ? 'تكرار شرب الماء كل'
                      : editingHabit.type === 'study'
                        ? 'مدة جلسة المذاكرة المحمية'
                        : 'مدة العد التنازلي'}
                  </label>
                  <div className="duration-inputs">
                    <div className="duration-field">
                      <label htmlFor="editHoursInput" className="form-sublabel">
                        الساعات
                      </label>
                      <input
                        id="editHoursInput"
                        type="number"
                        className="form-input num-input"
                        min={0}
                        max={23}
                        value={editHours}
                        onChange={(e) => setEditHours(Number(e.target.value))}
                      />
                    </div>
                    <span className="duration-sep">:</span>
                    <div className="duration-field">
                      <label htmlFor="editMinutesInput" className="form-sublabel">
                        الدقائق
                      </label>
                      <input
                        id="editMinutesInput"
                        type="number"
                        className="form-input num-input"
                        min={0}
                        max={59}
                        value={editMinutes}
                        onChange={(e) => setEditMinutes(Number(e.target.value))}
                      />
                    </div>
                  </div>
                  <div className="quick-presets">
                    <span className="presets-label">اختيار سريع:</span>
                    {[
                      { label: '١ دقيقة', h: 0, m: 1 },
                      { label: '١٥ دقيقة', h: 0, m: 15 },
                      { label: '٣٠ دقيقة', h: 0, m: 30 },
                      { label: 'ساعة', h: 1, m: 0 },
                      { label: 'ساعتان', h: 2, m: 0 }
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className="preset-chip"
                        onClick={() => {
                          setEditHours(preset.h);
                          setEditMinutes(preset.m);
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {editingHabit.type === 'coffee' && (
                <div className="schedule-panel">
                  <div className="form-group">
                    <label htmlFor="editCoffeeStartInput" className="form-sublabel">
                      وقت بدء القهوة (الفتح)
                    </label>
                    <input
                      id="editCoffeeStartInput"
                      type="time"
                      className="form-input time-input"
                      value={editStartTime}
                      onChange={(e) => setEditStartTime(e.target.value)}
                    />
                  </div>
                  <div className="form-group" style={{ marginTop: '0.75rem' }}>
                    <label htmlFor="editTargetTimeInput" className="form-sublabel">
                      آخر موعد لشرب القهوة (الإغلاق)
                    </label>
                    <input
                      id="editTargetTimeInput"
                      type="time"
                      className="form-input time-input"
                      value={editTargetTime}
                      onChange={(e) => setEditTargetTime(e.target.value)}
                    />
                  </div>
                  <p className="field-hint">
                    النافذة اليومية للقهوة: من {formatTimeStringShort(editStartTime || '06:00')} حتى{' '}
                    {formatTimeStringShort(editTargetTime || '18:00')} (مع تنبيه قبل الإغلاق بـ 10 دقائق)
                  </p>
                </div>
              )}

              {(editingHabit.type === 'sleep' ||
                (editingHabit.type === 'custom' && editMode === 'targetTime')) && (
                <div className="schedule-panel">
                  <label htmlFor="editTargetTimeInput" className="form-sublabel">
                    {editingHabit.type === 'sleep'
                      ? 'موعد النوم الثابت'
                      : 'اختاري وقت الانتهاء المستهدف'}
                  </label>
                  <input
                    id="editTargetTimeInput"
                    type="time"
                    className="form-input time-input"
                    value={editTargetTime}
                    onChange={(e) => setEditTargetTime(e.target.value)}
                  />
                  <p className="field-hint">{targetTimePreview}</p>
                </div>
              )}

              {editingHabit.type === 'water' && (
                <div className="form-group">
                  <label htmlFor="editWaterGoalInput" className="form-label">
                    الهدف اليومي للأكواب
                  </label>
                  <input
                    id="editWaterGoalInput"
                    type="number"
                    className="form-input num-input"
                    min={1}
                    max={20}
                    value={editWaterGoal}
                    onChange={(e) => setEditWaterGoal(Number(e.target.value))}
                  />
                </div>
              )}

              {editingHabit.type === 'sleep' && (
                <div className="form-group">
                  <label className="form-label">الحد الأدنى لمدة النوم (ساعات : دقائق)</label>
                  <div className="duration-inputs">
                    <div className="duration-field">
                      <label htmlFor="editSleepHoursInput" className="form-sublabel">
                        الساعات
                      </label>
                      <input
                        id="editSleepHoursInput"
                        type="number"
                        className="form-input num-input"
                        min={1}
                        max={16}
                        value={editSleepHours}
                        onChange={(e) => setEditSleepHours(Number(e.target.value))}
                      />
                    </div>
                    <span className="duration-sep">:</span>
                    <div className="duration-field">
                      <label htmlFor="editSleepMinutesInput" className="form-sublabel">
                        الدقائق
                      </label>
                      <input
                        id="editSleepMinutesInput"
                        type="number"
                        className="form-input num-input"
                        min={0}
                        max={59}
                        value={editSleepMinutes}
                        onChange={(e) => setEditSleepMinutes(Number(e.target.value))}
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-soft"
                  onClick={() => setEditingHabit(null)}
                >
                  إلغاء
                </button>
                <button type="submit" className="btn btn-primary">
                  حفظ وبدء المؤقت ✨
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Custom Section Modal */}
      {isAddModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsAddModalOpen(false);
          }}
        >
          <div className="modal-card">
            <div className="modal-header">
              <h2 className="modal-title">إضافة قسم جديد 🌸</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setIsAddModalOpen(false)}
                aria-label="إغلاق"
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleAddHabitSubmit} className="modal-body">
              <div className="form-group">
                <label htmlFor="newHabitName" className="form-label">
                  اسم القسم
                </label>
                <input
                  id="newHabitName"
                  type="text"
                  className="form-input"
                  placeholder="مثال: العناية بالبشرة، قراءة، رياضة..."
                  value={newHabitName}
                  onChange={(e) => setNewHabitName(e.target.value)}
                  required
                  maxLength={30}
                />
              </div>

              <div className="form-group">
                <label htmlFor="newHabitSubtitle" className="form-label">
                  وصف لطيف (اختياري)
                </label>
                <input
                  id="newHabitSubtitle"
                  type="text"
                  className="form-input"
                  placeholder="مثال: لحظات هادئة لنفسكِ"
                  value={newHabitSubtitle}
                  onChange={(e) => setNewHabitSubtitle(e.target.value)}
                  maxLength={45}
                />
              </div>

              <div className="form-group">
                <label className="form-label">اختاري الأيقونة</label>
                <div className="icon-picker-grid">
                  {ICON_KEYS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      className={`icon-option ${newHabitIcon === key ? 'selected' : ''}`}
                      onClick={() => setNewHabitIcon(key)}
                    >
                      <HabitIcon icon={key} size={22} />
                      <span>{ICON_META[key].label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">المدة التنازلية المبدئية</label>
                <div className="duration-inputs">
                  <div className="duration-field">
                    <label htmlFor="newHoursInput" className="form-sublabel">
                      الساعات
                    </label>
                    <input
                      id="newHoursInput"
                      type="number"
                      className="form-input num-input"
                      min={0}
                      max={23}
                      value={newHabitHours}
                      onChange={(e) => setNewHabitHours(Number(e.target.value))}
                    />
                  </div>
                  <span className="duration-sep">:</span>
                  <div className="duration-field">
                    <label htmlFor="newMinutesInput" className="form-sublabel">
                      الدقائق
                    </label>
                    <input
                      id="newMinutesInput"
                      type="number"
                      className="form-input num-input"
                      min={0}
                      max={59}
                      value={newHabitMinutes}
                      onChange={(e) => setNewHabitMinutes(Number(e.target.value))}
                    />
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-soft"
                  onClick={() => setIsAddModalOpen(false)}
                >
                  إلغاء
                </button>
                <button type="submit" className="btn btn-primary">
                  إضافة القسم ✨
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirmation Modal (Early Study Stop / Early Sleep Wakeup) */}
      {confirmWarning && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmWarning(null);
          }}
        >
          <div className="modal-card confirm-warning-card">
            <div className="modal-header confirm-warning-header">
              <h2 className="modal-title">{confirmWarning.title}</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setConfirmWarning(null)}
                aria-label="إغلاق"
              >
                ✕
              </button>
            </div>
            <div className="modal-body">
              <p className="confirm-warning-text">{confirmWarning.body}</p>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setConfirmWarning(null)}
                >
                  {confirmWarning.stayLabel}
                </button>
                <button
                  type="button"
                  className="btn btn-danger-soft"
                  onClick={() => {
                    const fn = confirmWarning.onConfirm;
                    setConfirmWarning(null);
                    fn();
                  }}
                >
                  {confirmWarning.proceedLabel}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Settings Slide-Over Drawer (Settings Only — Punishments Removed) */}
      {isDrawerOpen && (
        <>
          <div
            className="drawer-backdrop"
            aria-hidden="true"
            onClick={() => setIsDrawerOpen(false)}
          />
          <aside className="settings-drawer" role="dialog" aria-modal="true">
            <div className="drawer-header">
              <h2 className="drawer-title">الإعدادات ⚙️</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setIsDrawerOpen(false)}
                aria-label="إغلاق الدرج"
              >
                ✕
              </button>
            </div>

            <div className="drawer-body">
              {member.accessCode && (
                <section className="drawer-section">
                  <div className="drawer-section-head">
                    <h3>🔑 رمز الدخول الشخصي</h3>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleCopyAccessCode}
                    >
                      📋 نسخ الرمز
                    </button>
                  </div>
                  <div className="access-code-drawer-card">
                    <div className="access-code-digits" dir="ltr">
                      {member.accessCode}
                    </div>
                    <p className="drawer-hint">
                      احتفظي بالرمز للعودة لحسابك لو خرجتِ بالخطأ
                    </p>
                  </div>
                </section>
              )}

              <section className="drawer-section">
                <h3>التنبيهات وإدارة اليوم</h3>
                <div className="setting-row">
                  <div>
                    <strong>صوت التنبيه اللطيف</strong>
                    <p className="drawer-hint">نغمة هادئة قبل انتهاء الوقت بـ 10 دقائق</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-soft btn-sm"
                    onClick={() => playSoftChime('test')}
                  >
                    تجربة الصوت 🔔
                  </button>
                </div>

                <div className="setting-row">
                  <div>
                    <strong>إعادة تعيين مهام اليوم</strong>
                    <p className="drawer-hint">بدء دورة جديدة لجميع الأقسام مع حفظ الإعدادات</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger-soft btn-sm"
                    onClick={() => {
                      const resetNow = Date.now();
                      const freshHabits = state.habits.map((h) => {
                        const fresh = resetHabitCycle(h, resetNow);
                        if (fresh.type === 'water') fresh.cupsToday = 0;
                        if (fresh.type === 'study') fresh.sessionsToday = 0;
                        return fresh;
                      });
                      setDismissedBannerIds([]);
                      clearPreExpiryReminderFlag('ALL');
                      commitState(
                        {
                          ...state,
                          habits: freshHabits,
                          lastActiveDate: getLocalDateKey(resetNow)
                        },
                        {
                          action: 'reset_all_day',
                          message: 'أعادت تعيين مهام اليوم بالكامل ✨'
                        }
                      );
                      setIsDrawerOpen(false);
                      showToast('تم بدء يوم جديد وتنشيط جميع المؤقتات 🌸');
                    }}
                  >
                    يوم جديد ✨
                  </button>
                </div>
              </section>
            </div>
          </aside>
        </>
      )}

      {/* iOS Home Screen Push Guide Modal */}
      {showIosGuideModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowIosGuideModal(false);
          }}
        >
          <div className="modal-card">
            <div className="modal-header">
              <h2 className="modal-title">تفعيل الإشعارات على الآيفون 🔔</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setShowIosGuideModal(false)}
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
                  onClick={() => setShowIosGuideModal(false)}
                >
                  حسناً، فهمت 🌸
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
    </>
  );
}

/* ---------------------------------------------------------
 * Habit Card Presentation Component
 * --------------------------------------------------------- */
function HabitCard({
  habit,
  evalState,
  now,
  onAction
}: {
  habit: Habit;
  evalState: ReturnType<typeof evaluateHabit>;
  now: number;
  onAction: (action: string, habit: Habit) => void;
}) {
  const cardClasses = ['habit-card'];
  if (evalState.phase === 'warning') cardClasses.push('is-warning');
  if (evalState.phase === 'completed') cardClasses.push('is-completed');
  if (evalState.phase === 'expired') cardClasses.push('is-expired');
  if (evalState.phase === 'sleeping') cardClasses.push('is-sleeping');
  if (evalState.phase === 'idle') cardClasses.push('is-idle');

  let counterBadge = '';
  let statusLabel = 'قيد التقدم ✨';
  let statusClass = 'habit-status-pill';
  let displayText = formatCountdown(evalState.remainingMs);
  let metaText = '';
  let miniPct = Math.round(evalState.progressRatio * 100);
  let lockNote = '';
  let actions: React.ReactNode = null;

  if (habit.type === 'water') {
    const goal = habit.dailyGoal || 8;
    const cups = habit.cupsToday || 0;
    counterBadge = `💧 ${cups} / ${goal} أكواب اليوم`;
    if (cups >= goal) cardClasses.push('is-completed');
    statusLabel =
      evalState.phase === 'warning'
        ? 'باقي 10 دقائق على شرب الماء!'
        : cups >= goal
          ? 'أتممتِ هدف اليوم واستمري ✨'
          : 'دورة كل ساعة جارية 💧';
    metaText = `كل ${formatDurationLabel(habit.durationHours, habit.durationMinutes)} • الكوب القادم ${formatClockTime(habit.targetTimestamp || now)}`;
    actions = (
      <>
        <button type="button" className="done-btn" onClick={() => onAction('water-cup', habit)}>
          ✓ تم (شربت كوباً)
        </button>
        <button
          type="button"
          className="reset-btn"
          title="إعادة ضبط الساعة"
          onClick={() => onAction('reset', habit)}
        >
          ↻ إعادة
        </button>
      </>
    );
  } else if (habit.type === 'coffee') {
    const openLabel = formatTimeStringShort(habit.startTime || '06:00');
    const closeLabel = formatTimeStringShort(habit.targetTime || '18:00');
    counterBadge = `☕ ${habit.cupsToday || 0} / 1 كوب اليوم`;
    if (evalState.phase === 'completed') {
      statusLabel = 'تم أخذ جرعة القهوة اليومية ☕';
      statusClass += ' done-pill';
      displayText = '1 / 1 مكتمل ✨';
      metaText = `أُخذت الساعة ${formatClockTime(habit.completedAt || now)} — ممنوع كوب إضافي اليوم`;
      miniPct = 100;
      actions = (
        <button
          type="button"
          className="done-btn is-coffee-locked"
          onClick={() => onAction('coffee-extra-warn', habit)}
        >
          ✓ تم أخذ الجرعة اليومية ☕
        </button>
      );
    } else if (evalState.phase === 'expired') {
      statusLabel = `انتهى وقت القهوة لليوم — يفتح الساعة ${openLabel} ⏰`;
      statusClass += ' expired-pill';
      displayText = formatCountdown(evalState.remainingMs);
      metaText = `النافذة اليومية (${openLabel} – ${closeLabel}) مغلقة حالياً • متأخر`;
      actions = (
        <button type="button" className="done-btn is-locked" disabled>
          مغلق حتى {openLabel}
        </button>
      );
    } else {
      statusLabel =
        evalState.phase === 'warning'
          ? `باقي 10 دقائق على آخر موعد (${closeLabel})!`
          : `القهوة متاحة (${openLabel} – ${closeLabel}) ☕`;
      metaText = `آخر موعد اليوم: ${closeLabel}`;
      actions = (
        <>
          <button type="button" className="done-btn" onClick={() => onAction('coffee-done', habit)}>
            ✓ تم (شربت قهوتي)
          </button>
          <button type="button" className="reset-btn" onClick={() => onAction('reset', habit)}>
            ↻ إعادة
          </button>
        </>
      );
    }
  } else if (habit.type === 'study') {
    counterBadge = `📚 جلسات اليوم: ${habit.sessionsToday || 0}`;
    if (evalState.phase === 'idle') {
      statusLabel = 'جاهزة لبدء الجلسة ✨';
      metaText = `مدة الجلسة: ${formatDurationLabel(habit.durationHours, habit.durationMinutes)} (قفل صارم)`;
      actions = (
        <button type="button" className="done-btn" onClick={() => onAction('study-start', habit)}>
          ▶ ابدأ المذاكرة
        </button>
      );
    } else if (evalState.phase === 'completed') {
      statusLabel = 'تم إنجاز الجلسة بنجاح 🎉';
      statusClass += ' done-pill';
      displayText = 'مكتمل 🎉';
      metaText = `أُنهيت الساعة ${formatClockTime(habit.completedAt || now)}`;
      miniPct = 100;
      actions = (
        <>
          <button type="button" className="done-btn is-done-state" disabled>
            ✓ تم الإنجاز
          </button>
          <button type="button" className="reset-btn" onClick={() => onAction('reset', habit)}>
            ↻ جلسة جديدة
          </button>
        </>
      );
    } else if (evalState.phase === 'expired') {
      statusLabel = 'متوقفة مبكراً ⏰';
      statusClass += ' expired-pill';
      metaText = 'تم إيقاف الجلسة قبل اكتمالها';
      actions = (
        <>
          <button type="button" className="done-btn is-locked" disabled>
            متوقفة
          </button>
          <button type="button" className="reset-btn" onClick={() => onAction('reset', habit)}>
            ↻ جلسة جديدة
          </button>
        </>
      );
    } else {
      const unlocked = Boolean(evalState.canCompleteNow);
      statusLabel = unlocked ? 'اللحظات الأخيرة — فُتح الإتمام ✨' : 'جلسة مذاكرة نشطة 🔒';
      metaText = `تنتهي الساعة ${formatClockTime(habit.targetTimestamp || now)} • لا يمكن الإيقاف المؤقت`;
      lockNote = unlocked
        ? 'يمكنكِ الآن الضغط على "تم" أو انتظار الإتمام التلقائي'
        : 'زر "تم" مقفول حتى انتهاء الوقت الكامل 🔒';
      actions = (
        <>
          <button
            type="button"
            className={`done-btn ${unlocked ? '' : 'is-locked'}`}
            disabled={!unlocked}
            onClick={() => onAction('study-done', habit)}
          >
            {unlocked ? '✓ تم الإنجاز' : '🔒 مقفول'}
          </button>
          <button
            type="button"
            className="abort-btn"
            onClick={() => onAction('study-abort', habit)}
          >
            إنهاء مبكر
          </button>
        </>
      );
    }
  } else if (habit.type === 'sleep') {
    const minSleepLabel = formatDurationLabel(habit.minSleepHours ?? 8, habit.minSleepMinutes ?? 0);
    if (evalState.phase === 'completed') {
      counterBadge = `🌙 هدف ${minSleepLabel} مكتمل`;
      statusLabel = 'نوم صحي ومكتمل 🎉';
      statusClass += ' done-pill';
      displayText = 'أحسنتِ ☀️';
      metaText = `استيقظتِ بنشاط الساعة ${formatClockTime(habit.completedAt || now)}`;
      miniPct = 100;
      actions = (
        <>
          <button type="button" className="done-btn is-done-state" disabled>
            ✓ تم إتمام النوم
          </button>
          <button type="button" className="reset-btn" onClick={() => onAction('reset', habit)}>
            ↻ دورة جديدة
          </button>
        </>
      );
    } else if (evalState.phase === 'expired') {
      counterBadge = '🌙 متأخر عن هدف النوم';
      statusLabel = 'متأخر — لم يكتمل هدف النوم ⏰';
      statusClass += ' expired-pill';
      metaText = 'تجاوزتِ موعد النوم أو استيقظتِ قبل إتمام 8 ساعات';
      actions = (
        <>
          <button type="button" className="done-btn is-locked" disabled>
            انتهى الوقت
          </button>
          <button type="button" className="reset-btn" onClick={() => onAction('reset', habit)}>
            ↻ دورة جديدة
          </button>
        </>
      );
    } else if (evalState.phase === 'sleeping') {
      counterBadge = `💤 المرحلة ٢: مدة النوم (${minSleepLabel})`;
      statusLabel = evalState.goalReached
        ? 'أتممتِ 8 ساعات نوم بنجاح! ✨'
        : 'جاري احتساب ساعات النوم 🌙';
      displayText = evalState.goalReached
        ? formatDurationFromMs(evalState.elapsedMs || 0)
        : formatCountdown(evalState.remainingMs);
      metaText = evalState.goalReached
        ? `نمتِ ${formatDurationFromMs(evalState.elapsedMs || 0)} — يمكنكِ الضغط على استيقظت (تم)`
        : `نمتِ: ${formatDurationFromMs(evalState.elapsedMs || 0)} • الاستيقاظ المتوقع: ${formatClockTime(habit.sleepGoalTimestamp || now)}`;
      actions = (
        <button type="button" className="done-btn" onClick={() => onAction('sleep-wakeup', habit)}>
          ☀️ استيقظت (تم)
        </button>
      );
    } else {
      counterBadge = `🌙 المرحلة ١: قبل النوم (${formatTimeString(habit.targetTime || '01:30')})`;
      statusLabel =
        evalState.phase === 'warning'
          ? 'باقي 10 دقائق على موعد النوم!'
          : 'العد التنازلي لموعد النوم 🌙';
      metaText = `الموعد: ${formatTimeString(habit.targetTime || '01:30')} • الحد الأدنى للنوم: ${minSleepLabel}`;
      actions = (
        <>
          <button type="button" className="done-btn" onClick={() => onAction('sleep-start', habit)}>
            🌙 بدأت النوم / تصبحين على خير
          </button>
          <button type="button" className="reset-btn" onClick={() => onAction('reset', habit)}>
            ↻ إعادة
          </button>
        </>
      );
    }
  } else {
    // Custom Habit
    if (evalState.phase === 'completed') {
      statusLabel = 'تم الإنجاز لليوم ✓';
      statusClass += ' done-pill';
      displayText = 'مكتمل 🎉';
      metaText = `أُنجزت الساعة ${formatClockTime(habit.completedAt || now)}`;
      miniPct = 100;
    } else if (evalState.phase === 'expired') {
      statusLabel = 'متأخر — انتهى الوقت ⏰';
      statusClass += ' expired-pill';
      metaText = 'انتهى الوقت المحدد للمهمة';
    } else {
      statusLabel = evalState.phase === 'warning' ? 'اقترب انتهاء الوقت!' : 'قيد التقدم ✨';
      metaText =
        habit.mode === 'targetTime'
          ? `الوقت المستهدف: ${formatClockTime(habit.targetTimestamp || now)}`
          : `المدة المضبوطة: ${formatDurationLabel(habit.durationHours, habit.durationMinutes)}`;
    }
    actions = (
      <>
        <button
          type="button"
          className={`done-btn ${evalState.phase === 'completed' ? 'is-done-state' : ''}`}
          disabled={evalState.phase === 'completed' || evalState.phase === 'expired'}
          onClick={() => onAction('custom-done', habit)}
        >
          {evalState.phase === 'completed'
            ? '✓ تم الإنجاز'
            : evalState.phase === 'expired'
              ? 'انتهى الوقت'
              : '✓ تم'}
        </button>
        <button type="button" className="reset-btn" onClick={() => onAction('reset', habit)}>
          ↻ إعادة
        </button>
      </>
    );
  }

  return (
    <article className={cardClasses.join(' ')}>
      <div className="card-header">
        <div className="card-identity">
          <div className="habit-icon-box" aria-hidden="true">
            <HabitIcon icon={habit.icon} size={24} />
          </div>
          <div className="card-titles">
            <h3 className="habit-name">{habit.name}</h3>
            <p className="habit-subtitle">{habit.subtitle || 'عادة يومية جميلة'}</p>
          </div>
        </div>
        <div className="card-tool-buttons">
          <button
            type="button"
            className="card-tool-btn"
            title="إعدادات الوقت"
            aria-label="تعديل الوقت"
            onClick={() => onAction('edit', habit)}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          {!habit.isCore && (
            <button
              type="button"
              className="card-tool-btn delete-btn"
              title="حذف القسم"
              aria-label="حذف القسم"
              onClick={() => onAction('delete', habit)}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <div className="card-timer-block">
        {counterBadge && (
          <div className="habit-counter-row">
            <span className="habit-counter-badge">{counterBadge}</span>
          </div>
        )}
        <span className={statusClass}>{statusLabel}</span>
        <div className="countdown-display">{displayText}</div>
        <div className="schedule-meta">{metaText}</div>
        <div className="mini-progress-track">
          <div className="mini-progress-fill" style={{ width: `${miniPct}%` }} />
        </div>
      </div>

      {lockNote && <div className="lock-note">{lockNote}</div>}
      <div className="card-actions">{actions}</div>
    </article>
  );
}
