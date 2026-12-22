export type HabitType = 'water' | 'coffee' | 'study' | 'sleep' | 'custom';
export type HabitStatus = 'idle' | 'active' | 'completed' | 'expired';
export type SleepStage = 'bedtime' | 'sleeping' | 'completed' | 'expired';
export type HabitIconKey =
  | 'study'
  | 'coffee'
  | 'water'
  | 'sleep'
  | 'sparkles'
  | 'heart'
  | 'flower'
  | 'fitness';

export interface Habit {
  id: string;
  type: HabitType;
  name: string;
  subtitle: string;
  icon: HabitIconKey | string;
  isCore: boolean;
  // Duration / target schedule
  mode?: 'duration' | 'targetTime';
  durationHours?: number;
  durationMinutes?: number;
  startTime?: string;
  targetTime?: string;
  // Water specific
  dailyGoal?: number;
  cupsToday?: number;
  lastCupAt?: number | null;
  // Coffee specific
  dailyLimit?: number;
  // Study specific
  sessionsToday?: number;
  // Sleep specific
  minSleepHours?: number;
  minSleepMinutes?: number;
  stage?: SleepStage;
  sleepStartedAt?: number | null;
  sleepGoalTimestamp?: number | null;
  sleepGoalMs?: number;
  // Common timing & status
  startedAt: number | null;
  targetTimestamp: number | null;
  totalDurationMs: number;
  status: HabitStatus;
  completedAt?: number | null;
  warningNotified: boolean;
}

export interface LeaderNote {
  id: string;
  text: string;
  authorName: string;
  authorEmail: string;
  createdAt: number;
}

export interface ActivityLogEntry {
  id?: string;
  action: string;
  habitId?: string | null;
  habitName?: string | null;
  message: string;
  createdAtMs: number;
}

export interface ImtinanSettings {
  soundEnabled: boolean;
}

export interface ImtinanState {
  version: number;
  lastActiveDate: string;
  habits: Habit[];
  leaderNotes: LeaderNote[];
  points: number;
  lastActivityText: string;
  lastActivityAt: number;
  settings: ImtinanSettings;
}

export interface HabitEvaluation {
  phase: 'idle' | 'active' | 'warning' | 'completed' | 'expired' | 'sleeping' | 'auto_complete';
  stage?: SleepStage;
  remainingMs: number;
  elapsedMs?: number;
  progressRatio: number;
  isWarning: boolean;
  isExpired: boolean;
  isOutsideWindow?: boolean;
  nextOpenTimestamp?: number;
  windowEndTimestamp?: number;
  canCompleteNow?: boolean;
  unlockWindow?: number;
  goalReached?: boolean;
  thresholdMs?: number;
}

export interface DailyProgress {
  completed: number;
  total: number;
  percentage: number;
}

export interface HabitTemplate {
  id?: string;
  type: HabitType;
  name: string;
  subtitle?: string;
  icon?: HabitIconKey | string;
  isCore?: boolean;
  mode?: 'duration' | 'targetTime';
  durationHours?: number;
  durationMinutes?: number;
  startTime?: string;
  targetTime?: string;
  dailyGoal?: number;
  dailyLimit?: number;
  minSleepHours?: number;
  minSleepMinutes?: number;
}

export const STORAGE_KEY = 'imtinan_app_state_v2';
export const TEN_MINUTES_MS = 10 * 60 * 1000;
export const WARNING_RATIO = 0.15;
export const MIN_WARNING_MS = 5 * 1000;

export const CORE_HABIT_TEMPLATES: HabitTemplate[] = [
  {
    id: 'study',
    type: 'study',
    name: 'المذاكرة',
    icon: 'study',
    subtitle: 'جلسة تركيز محمية لمدة ساعة',
    durationHours: 1,
    durationMinutes: 0,
    isCore: true
  },
  {
    id: 'coffee',
    type: 'coffee',
    name: 'القهوة',
    icon: 'coffee',
    subtitle: 'كوب واحد يومياً (6:00 ص – 6:00 م)',
    startTime: '06:00',
    targetTime: '18:00',
    dailyLimit: 1,
    isCore: true
  },
  {
    id: 'water',
    type: 'water',
    name: 'الماء',
    icon: 'water',
    subtitle: 'كوب ماء كل ساعة بانتظام',
    durationHours: 1,
    durationMinutes: 0,
    dailyGoal: 8,
    isCore: true
  },
  {
    id: 'sleep',
    type: 'sleep',
    name: 'النوم',
    icon: 'sleep',
    subtitle: 'النوم قبل 1:30 ص لمدة 8 ساعات',
    targetTime: '01:30',
    minSleepHours: 8,
    minSleepMinutes: 0,
    isCore: true
  }
];

export function getLocalDateKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function durationToMs(hours?: number, minutes?: number): number {
  const safeHours = Math.max(0, Math.min(99, Number(hours) || 0));
  const safeMinutes = Math.max(0, Math.min(59, Number(minutes) || 0));
  return (safeHours * 60 + safeMinutes) * 60 * 1000;
}

export function computeTargetFromTimeOfDay(
  timeStr: string,
  nowMs: number
): { targetTimestamp: number; totalDurationMs: number } {
  const parts = String(timeStr || '23:00').split(':');
  const hours = Math.max(0, Math.min(23, parseInt(parts[0], 10) || 0));
  const minutes = Math.max(0, Math.min(59, parseInt(parts[1], 10) || 0));

  const target = new Date(nowMs);
  target.setHours(hours, minutes, 0, 0);

  if (target.getTime() <= nowMs + 1000) {
    target.setDate(target.getDate() + 1);
  }

  const targetTimestamp = target.getTime();
  const totalDurationMs = Math.max(1000, targetTimestamp - nowMs);
  return { targetTimestamp, totalDurationMs };
}

export function getWarningThresholdMs(totalDurationMs: number, preferredMs?: number): number {
  const total = Math.max(1000, Number(totalDurationMs) || 60000);
  const cap = typeof preferredMs === 'number' ? preferredMs : TEN_MINUTES_MS;
  if (total >= cap * 1.5) {
    return cap;
  }
  return Math.max(MIN_WARNING_MS, Math.min(cap, Math.round(total * WARNING_RATIO)));
}

export function getStudyUnlockWindowMs(totalDurationMs: number): number {
  const total = Math.max(1000, Number(totalDurationMs) || 60000);
  return total >= 5 * 60 * 1000 ? 60 * 1000 : Math.min(10 * 1000, Math.round(total * 0.2));
}

export function parseTimeOfDay(timeStr: string, fallbackH: number, fallbackM: number): { hours: number; minutes: number } {
  const parts = String(timeStr || '').split(':');
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  return {
    hours: Number.isFinite(h) ? Math.max(0, Math.min(23, h)) : fallbackH,
    minutes: Number.isFinite(m) ? Math.max(0, Math.min(59, m)) : fallbackM
  };
}

export function computeDailyCoffeeWindow(
  startTimeStr: string = '06:00',
  endTimeStr: string = '18:00',
  nowMs: number = Date.now()
): {
  isOpen: boolean;
  windowStartMs: number;
  windowEndMs: number;
  nextOpenMs: number;
  remainingMs: number;
  totalDurationMs: number;
} {
  const start = parseTimeOfDay(startTimeStr, 6, 0);
  const end = parseTimeOfDay(endTimeStr, 18, 0);

  const d = new Date(nowMs);
  const y = d.getFullYear();
  const mo = d.getMonth();
  const day = d.getDate();

  const todayStart = new Date(y, mo, day, start.hours, start.minutes, 0, 0).getTime();
  const todayEnd = new Date(y, mo, day, end.hours, end.minutes, 0, 0).getTime();

  // Normal daytime window (e.g., 06:00 -> 18:00)
  if (todayEnd > todayStart) {
    const totalDurationMs = Math.max(60 * 1000, todayEnd - todayStart);
    if (nowMs >= todayStart && nowMs < todayEnd) {
      return {
        isOpen: true,
        windowStartMs: todayStart,
        windowEndMs: todayEnd,
        nextOpenMs: todayStart,
        remainingMs: todayEnd - nowMs,
        totalDurationMs
      };
    }
    const nextOpenMs = nowMs < todayStart ? todayStart : todayStart + 24 * 60 * 60 * 1000;
    return {
      isOpen: false,
      windowStartMs: todayStart,
      windowEndMs: todayEnd,
      nextOpenMs,
      remainingMs: Math.max(0, nextOpenMs - nowMs),
      totalDurationMs
    };
  }

  // Fallback for overnight custom window (start >= end)
  const tomorrowEnd = todayEnd + 24 * 60 * 60 * 1000;
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
  if (nowMs >= todayStart) {
    return {
      isOpen: true,
      windowStartMs: todayStart,
      windowEndMs: tomorrowEnd,
      nextOpenMs: todayStart,
      remainingMs: Math.max(0, tomorrowEnd - nowMs),
      totalDurationMs: Math.max(60 * 1000, tomorrowEnd - todayStart)
    };
  }
  if (nowMs < todayEnd) {
    return {
      isOpen: true,
      windowStartMs: yesterdayStart,
      windowEndMs: todayEnd,
      nextOpenMs: yesterdayStart,
      remainingMs: Math.max(0, todayEnd - nowMs),
      totalDurationMs: Math.max(60 * 1000, todayEnd - yesterdayStart)
    };
  }
  return {
    isOpen: false,
    windowStartMs: todayStart,
    windowEndMs: tomorrowEnd,
    nextOpenMs: todayStart,
    remainingMs: Math.max(0, todayStart - nowMs),
    totalDurationMs: Math.max(60 * 1000, tomorrowEnd - todayStart)
  };
}

export function createHabit(template: HabitTemplate, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const type = template.type || 'custom';

  if (type === 'water') {
    const intervalMs = Math.max(60 * 1000, durationToMs(template.durationHours, template.durationMinutes));
    return {
      id: template.id || 'water',
      type: 'water',
      name: template.name || 'الماء',
      subtitle: template.subtitle || 'كوب ماء كل ساعة بانتظام',
      icon: template.icon || 'water',
      isCore: Boolean(template.isCore),
      durationHours: Number(template.durationHours) || 0,
      durationMinutes: Number(template.durationMinutes) || 0,
      dailyGoal: Math.max(1, Number(template.dailyGoal) || 8),
      cupsToday: 0,
      lastCupAt: null,
      startedAt: now,
      targetTimestamp: now + intervalMs,
      totalDurationMs: intervalMs,
      status: 'active',
      warningNotified: false
    };
  }

  if (type === 'coffee') {
    const startTime = template.startTime || '06:00';
    const targetTime = template.targetTime || '18:00';
    const win = computeDailyCoffeeWindow(startTime, targetTime, now);
    return {
      id: template.id || 'coffee',
      type: 'coffee',
      name: template.name || 'القهوة',
      subtitle: template.subtitle || 'كوب واحد يومياً (6:00 ص – 6:00 م)',
      icon: template.icon || 'coffee',
      isCore: Boolean(template.isCore),
      startTime,
      targetTime,
      dailyLimit: 1,
      cupsToday: 0,
      startedAt: win.windowStartMs,
      targetTimestamp: win.windowEndMs,
      totalDurationMs: win.totalDurationMs,
      status: 'active',
      completedAt: null,
      warningNotified: false
    };
  }

  if (type === 'study') {
    const totalMs = Math.max(60 * 1000, durationToMs(template.durationHours, template.durationMinutes));
    return {
      id: template.id || 'study',
      type: 'study',
      name: template.name || 'المذاكرة',
      subtitle: template.subtitle || 'جلسة تركيز محمية لمدة ساعة',
      icon: template.icon || 'study',
      isCore: Boolean(template.isCore),
      durationHours: Number(template.durationHours) || 0,
      durationMinutes: Number(template.durationMinutes) || 0,
      sessionsToday: 0,
      startedAt: null,
      targetTimestamp: null,
      totalDurationMs: totalMs,
      status: 'idle',
      completedAt: null,
      warningNotified: false
    };
  }

  if (type === 'sleep') {
    const bedtime = computeTargetFromTimeOfDay(template.targetTime || '01:30', now);
    const minH = typeof template.minSleepHours === 'number' ? template.minSleepHours : 8;
    const minM = typeof template.minSleepMinutes === 'number' ? template.minSleepMinutes : 0;
    return {
      id: template.id || 'sleep',
      type: 'sleep',
      name: template.name || 'النوم',
      subtitle: template.subtitle || 'النوم قبل 1:30 ص لمدة 8 ساعات',
      icon: template.icon || 'sleep',
      isCore: Boolean(template.isCore),
      targetTime: template.targetTime || '01:30',
      minSleepHours: minH,
      minSleepMinutes: minM,
      stage: 'bedtime',
      startedAt: now,
      targetTimestamp: bedtime.targetTimestamp,
      totalDurationMs: bedtime.totalDurationMs,
      sleepStartedAt: null,
      sleepGoalTimestamp: null,
      sleepGoalMs: Math.max(60 * 1000, durationToMs(minH, minM)),
      status: 'active',
      completedAt: null,
      warningNotified: false
    };
  }

  const mode = template.mode === 'targetTime' ? 'targetTime' : 'duration';
  const sched =
    mode === 'targetTime'
      ? computeTargetFromTimeOfDay(template.targetTime || '20:00', now)
      : (() => {
          const ms = Math.max(60 * 1000, durationToMs(template.durationHours, template.durationMinutes));
          return { targetTimestamp: now + ms, totalDurationMs: ms };
        })();

  return {
    id: template.id || 'custom_' + Math.random().toString(36).slice(2, 9),
    type: 'custom',
    name: template.name,
    subtitle: template.subtitle || 'عادة يومية مخصصة',
    icon: template.icon || 'sparkles',
    isCore: false,
    mode,
    durationHours: Number(template.durationHours) || 0,
    durationMinutes: Number(template.durationMinutes) || 0,
    targetTime: template.targetTime || '20:00',
    startedAt: now,
    targetTimestamp: sched.targetTimestamp,
    totalDurationMs: sched.totalDurationMs,
    status: 'active',
    completedAt: null,
    warningNotified: false
  };
}

export function createInitialState(nowMs: number = Date.now()): ImtinanState {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  return {
    version: 3,
    lastActiveDate: getLocalDateKey(now),
    habits: CORE_HABIT_TEMPLATES.map((tpl) => createHabit(tpl, now)),
    leaderNotes: [],
    points: 0,
    lastActivityText: 'بدء يوم جديد في امتنان ✨',
    lastActivityAt: now,
    settings: {
      soundEnabled: true
    }
  };
}

export function evaluateHabit(
  habit: Habit,
  nowMs: number = Date.now()
): HabitEvaluation {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();

  if (habit.type === 'water') {
    const remainingMs = Math.max(0, (habit.targetTimestamp ?? now) - now);
    const total = Math.max(1000, habit.totalDurationMs);
    if (remainingMs === 0) {
      return {
        phase: 'expired',
        remainingMs: 0,
        progressRatio: 0,
        isWarning: false,
        isExpired: true
      };
    }
    const thresholdMs = getWarningThresholdMs(total, TEN_MINUTES_MS);
    const isWarning = remainingMs <= thresholdMs;
    return {
      phase: isWarning ? 'warning' : 'active',
      remainingMs,
      progressRatio: Math.max(0, Math.min(1, remainingMs / total)),
      isWarning,
      isExpired: false,
      thresholdMs
    };
  }

  if (habit.type === 'coffee') {
    const startTime = habit.startTime || '06:00';
    const targetTime = habit.targetTime || '18:00';
    const win = computeDailyCoffeeWindow(startTime, targetTime, now);

    if (habit.status === 'completed' || (habit.cupsToday ?? 0) >= 1) {
      return {
        phase: 'completed',
        remainingMs: 0,
        progressRatio: 1,
        isWarning: false,
        isExpired: false,
        isOutsideWindow: !win.isOpen,
        nextOpenTimestamp: win.nextOpenMs,
        windowEndTimestamp: win.windowEndMs
      };
    }

    if (!win.isOpen) {
      return {
        phase: 'expired',
        remainingMs: win.remainingMs,
        progressRatio: 0,
        isWarning: false,
        isExpired: true,
        isOutsideWindow: true,
        nextOpenTimestamp: win.nextOpenMs,
        windowEndTimestamp: win.windowEndMs
      };
    }

    const thresholdMs = getWarningThresholdMs(win.totalDurationMs, TEN_MINUTES_MS);
    const isWarning = win.remainingMs <= thresholdMs;
    return {
      phase: isWarning ? 'warning' : 'active',
      remainingMs: win.remainingMs,
      progressRatio: Math.max(0, Math.min(1, win.remainingMs / win.totalDurationMs)),
      isWarning,
      isExpired: false,
      isOutsideWindow: false,
      nextOpenTimestamp: win.nextOpenMs,
      windowEndTimestamp: win.windowEndMs,
      thresholdMs
    };
  }

  if (habit.type === 'study') {
    const total = Math.max(
      60 * 1000,
      habit.totalDurationMs || durationToMs(habit.durationHours, habit.durationMinutes)
    );
    if (habit.status === 'idle') {
      return {
        phase: 'idle',
        remainingMs: total,
        progressRatio: 1,
        isWarning: false,
        isExpired: false,
        canCompleteNow: false
      };
    }
    if (habit.status === 'completed') {
      return {
        phase: 'completed',
        remainingMs: 0,
        progressRatio: 1,
        isWarning: false,
        isExpired: false,
        canCompleteNow: false
      };
    }
    if (habit.status === 'expired') {
      return {
        phase: 'expired',
        remainingMs: 0,
        progressRatio: 0,
        isWarning: false,
        isExpired: true,
        canCompleteNow: false
      };
    }
    const remainingMs = Math.max(0, (habit.targetTimestamp ?? now) - now);
    const unlockWindow = getStudyUnlockWindowMs(total);
    const canCompleteNow = remainingMs <= unlockWindow;
    if (remainingMs === 0) {
      return {
        phase: 'auto_complete',
        remainingMs: 0,
        progressRatio: 0,
        isWarning: false,
        isExpired: false,
        canCompleteNow: true
      };
    }
    return {
      phase: 'active',
      remainingMs,
      progressRatio: Math.max(0, Math.min(1, remainingMs / total)),
      isWarning: false,
      isExpired: false,
      canCompleteNow,
      unlockWindow
    };
  }

  if (habit.type === 'sleep') {
    if (habit.stage === 'completed' || habit.status === 'completed') {
      return {
        phase: 'completed',
        stage: 'completed',
        remainingMs: 0,
        progressRatio: 1,
        isWarning: false,
        isExpired: false
      };
    }
    if (habit.stage === 'expired' || habit.status === 'expired') {
      return {
        phase: 'expired',
        stage: 'expired',
        remainingMs: 0,
        progressRatio: 0,
        isWarning: false,
        isExpired: true
      };
    }
    if (habit.stage === 'sleeping') {
      const goalMs = Math.max(
        60 * 1000,
        habit.sleepGoalMs || durationToMs(habit.minSleepHours ?? 8, habit.minSleepMinutes ?? 0)
      );
      const elapsedMs = Math.max(0, now - (habit.sleepStartedAt || now));
      const remainingMs = Math.max(0, (habit.sleepGoalTimestamp || now) - now);
      const goalReached = remainingMs === 0;
      const progressRatio = Math.max(0, Math.min(1, elapsedMs / goalMs));
      return {
        phase: 'sleeping',
        stage: 'sleeping',
        elapsedMs,
        remainingMs,
        goalReached,
        progressRatio,
        isWarning: false,
        isExpired: false
      };
    }

    // Stage A: Bedtime countdown (warns at 10 minutes before bedtime)
    const remainingMs = Math.max(0, (habit.targetTimestamp ?? now) - now);
    if (remainingMs === 0) {
      return {
        phase: 'expired',
        stage: 'bedtime',
        remainingMs: 0,
        progressRatio: 0,
        isWarning: false,
        isExpired: true
      };
    }
    const total = Math.max(1000, habit.totalDurationMs);
    const thresholdMs = getWarningThresholdMs(total, TEN_MINUTES_MS);
    const isWarning = remainingMs <= thresholdMs;
    return {
      phase: isWarning ? 'warning' : 'active',
      stage: 'bedtime',
      remainingMs,
      progressRatio: Math.max(0, Math.min(1, remainingMs / total)),
      isWarning,
      isExpired: false,
      thresholdMs
    };
  }

  // Custom habit
  if (habit.status === 'completed') {
    return { phase: 'completed', remainingMs: 0, progressRatio: 1, isWarning: false, isExpired: false };
  }
  if (habit.status === 'expired') {
    return { phase: 'expired', remainingMs: 0, progressRatio: 0, isWarning: false, isExpired: true };
  }
  const remainingMs = Math.max(0, (habit.targetTimestamp ?? now) - now);
  if (remainingMs === 0) {
    return { phase: 'expired', remainingMs: 0, progressRatio: 0, isWarning: false, isExpired: true };
  }
  const total = Math.max(1000, habit.totalDurationMs || 1000);
  const thresholdMs = getWarningThresholdMs(total, TEN_MINUTES_MS);
  const isWarning = remainingMs <= thresholdMs;
  return {
    phase: isWarning ? 'warning' : 'active',
    remainingMs,
    progressRatio: Math.max(0, Math.min(1, remainingMs / total)),
    isWarning,
    isExpired: false,
    thresholdMs
  };
}

export function completeWaterCup(habit: Habit, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const intervalMs = Math.max(
    60 * 1000,
    habit.totalDurationMs || durationToMs(habit.durationHours, habit.durationMinutes)
  );
  return {
    ...habit,
    cupsToday: (habit.cupsToday || 0) + 1,
    lastCupAt: now,
    startedAt: now,
    targetTimestamp: now + intervalMs,
    totalDurationMs: intervalMs,
    status: 'active',
    warningNotified: false
  };
}

export function resetWaterCycle(habit: Habit, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const intervalMs = Math.max(60 * 1000, durationToMs(habit.durationHours, habit.durationMinutes));
  return {
    ...habit,
    startedAt: now,
    targetTimestamp: now + intervalMs,
    totalDurationMs: intervalMs,
    status: 'active',
    warningNotified: false
  };
}

export function logDailyCoffee(
  habit: Habit,
  nowMs: number = Date.now()
): { ok: true; habit: Habit } | { ok: false; reason: 'limit_reached' | 'outside_window'; habit: Habit } {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if ((habit.cupsToday || 0) >= 1 || habit.status === 'completed') {
    return { ok: false, reason: 'limit_reached', habit };
  }
  const win = computeDailyCoffeeWindow(habit.startTime || '06:00', habit.targetTime || '18:00', now);
  if (!win.isOpen) {
    return { ok: false, reason: 'outside_window', habit };
  }
  return {
    ok: true,
    habit: {
      ...habit,
      cupsToday: 1,
      status: 'completed',
      completedAt: now,
      warningNotified: false
    }
  };
}

export function startStudySession(habit: Habit, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const totalMs = Math.max(60 * 1000, durationToMs(habit.durationHours, habit.durationMinutes));
  return {
    ...habit,
    startedAt: now,
    targetTimestamp: now + totalMs,
    totalDurationMs: totalMs,
    status: 'active',
    completedAt: null,
    warningNotified: false
  };
}

export function completeStudySession(habit: Habit, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  return {
    ...habit,
    status: 'completed',
    completedAt: now,
    sessionsToday: (habit.sessionsToday || 0) + 1,
    warningNotified: false
  };
}

export function abortStudySession(habit: Habit): Habit {
  return {
    ...habit,
    status: 'expired'
  };
}

export function startSleepDuration(habit: Habit, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const goalMs = Math.max(60 * 1000, durationToMs(habit.minSleepHours ?? 8, habit.minSleepMinutes ?? 0));
  return {
    ...habit,
    stage: 'sleeping',
    status: 'active',
    sleepStartedAt: now,
    sleepGoalMs: goalMs,
    sleepGoalTimestamp: now + goalMs,
    warningNotified: false
  };
}

export function completeSleepGoal(habit: Habit, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  return {
    ...habit,
    stage: 'completed',
    status: 'completed',
    completedAt: now,
    warningNotified: false
  };
}

export function failSleepEarly(habit: Habit): Habit {
  return {
    ...habit,
    stage: 'expired',
    status: 'expired'
  };
}

export function markHabitDone(habit: Habit, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  return {
    ...habit,
    status: 'completed',
    completedAt: now,
    warningNotified: false
  };
}

export function resetHabitCycle(habit: Habit, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if (habit.type === 'water') {
    return resetWaterCycle(habit, now);
  }
  if (habit.type === 'coffee') {
    const startTime = habit.startTime || '06:00';
    const targetTime = habit.targetTime || '18:00';
    const win = computeDailyCoffeeWindow(startTime, targetTime, now);
    return {
      ...habit,
      startTime,
      targetTime,
      startedAt: win.windowStartMs,
      targetTimestamp: win.windowEndMs,
      totalDurationMs: win.totalDurationMs,
      cupsToday: 0,
      status: 'active',
      completedAt: null,
      warningNotified: false
    };
  }
  if (habit.type === 'study') {
    const totalMs = Math.max(60 * 1000, durationToMs(habit.durationHours, habit.durationMinutes));
    return {
      ...habit,
      startedAt: null,
      targetTimestamp: null,
      totalDurationMs: totalMs,
      status: 'idle',
      completedAt: null,
      warningNotified: false
    };
  }
  if (habit.type === 'sleep') {
    const bedtime = computeTargetFromTimeOfDay(habit.targetTime || '01:30', now);
    const goalMs = Math.max(60 * 1000, durationToMs(habit.minSleepHours ?? 8, habit.minSleepMinutes ?? 0));
    return {
      ...habit,
      stage: 'bedtime',
      status: 'active',
      startedAt: now,
      targetTimestamp: bedtime.targetTimestamp,
      totalDurationMs: bedtime.totalDurationMs,
      sleepStartedAt: null,
      sleepGoalTimestamp: null,
      sleepGoalMs: goalMs,
      completedAt: null,
      warningNotified: false
    };
  }

  const mode = habit.mode === 'targetTime' ? 'targetTime' : 'duration';
  const sched =
    mode === 'targetTime'
      ? computeTargetFromTimeOfDay(habit.targetTime || '20:00', now)
      : (() => {
          const ms = Math.max(60 * 1000, durationToMs(habit.durationHours, habit.durationMinutes));
          return { targetTimestamp: now + ms, totalDurationMs: ms };
        })();

  return {
    ...habit,
    startedAt: now,
    targetTimestamp: sched.targetTimestamp,
    totalDurationMs: sched.totalDurationMs,
    status: 'active',
    completedAt: null,
    warningNotified: false
  };
}

export function updateHabitSchedule(habit: Habit, updates: Partial<Habit>, nowMs: number = Date.now()): Habit {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  return resetHabitCycle({ ...habit, ...updates }, now);
}

export function isHabitCompletedForDay(habit: Habit): boolean {
  if (habit.type === 'water') {
    return (habit.cupsToday || 0) >= (habit.dailyGoal || 8);
  }
  if (habit.type === 'study') {
    return habit.status === 'completed' || (habit.sessionsToday || 0) >= 1;
  }
  if (habit.type === 'sleep') {
    return habit.stage === 'completed' || habit.status === 'completed';
  }
  return habit.status === 'completed';
}

export function getDailyProgress(habits: Habit[] | null | undefined): DailyProgress {
  const total = Array.isArray(habits) ? habits.length : 0;
  const completed = Array.isArray(habits) ? habits.filter(isHabitCompletedForDay).length : 0;
  const percentage = total === 0 ? 0 : Math.round((completed / total) * 100);
  return { completed, total, percentage };
}

export function applyDailyRollover(state: ImtinanState, nowMs: number = Date.now()): ImtinanState {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const today = getLocalDateKey(now);

  if (state.lastActiveDate === today) {
    return state;
  }

  const updatedHabits = state.habits.map((habit) => {
    if (habit.type === 'sleep' && habit.stage === 'sleeping') {
      return habit;
    }
    if (habit.type === 'water') {
      return { ...resetWaterCycle(habit, now), cupsToday: 0 };
    }
    if (habit.type === 'study') {
      if (habit.status === 'active' && (habit.targetTimestamp ?? 0) > now) {
        return { ...habit, sessionsToday: 0 };
      }
      return { ...resetHabitCycle(habit, now), sessionsToday: 0 };
    }
    return resetHabitCycle(habit, now);
  });

  return {
    ...state,
    lastActiveDate: today,
    habits: updatedHabits
  };
}

export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [
    String(hours).padStart(2, '0'),
    String(minutes).padStart(2, '0'),
    String(seconds).padStart(2, '0')
  ].join(':');
}

export function formatDurationFromMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [
    String(hours).padStart(2, '0'),
    String(minutes).padStart(2, '0'),
    String(seconds).padStart(2, '0')
  ].join(':');
}

export function formatClockTime(timestamp: number): string {
  const d = new Date(timestamp);
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const period = hours >= 12 ? 'م' : 'ص';
  hours = hours % 12 || 12;
  return `${String(hours).padStart(2, '0')}:${minutes} ${period}`;
}

export function formatTimeString(timeStr: string): string {
  const parts = String(timeStr || '00:00').split(':');
  let hours = Math.max(0, Math.min(23, parseInt(parts[0], 10) || 0));
  const minutes = String(Math.max(0, Math.min(59, parseInt(parts[1], 10) || 0))).padStart(2, '0');
  const period = hours >= 12 ? 'م' : 'ص';
  hours = hours % 12 || 12;
  return `${String(hours).padStart(2, '0')}:${minutes} ${period}`;
}

export function formatDurationLabel(hours?: number, minutes?: number): string {
  const h = Number(hours) || 0;
  const m = Number(minutes) || 0;
  const parts: string[] = [];
  if (h > 0) {
    parts.push(h === 1 ? 'ساعة' : h === 2 ? 'ساعتان' : `${h} ساعات`);
  }
  if (m > 0) {
    parts.push(m === 1 ? 'دقيقة' : m === 2 ? 'دقيقتان' : `${m} دقيقة`);
  }
  return parts.length ? parts.join(' و ') : 'دقيقة واحدة';
}

export function formatRelativeTimeAr(timestampMs?: number | null, nowMs: number = Date.now()): string {
  if (!timestampMs) return 'لا يوجد نشاط بعد';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 45) return 'الآن';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `منذ ${diffMin} دقيقة`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `منذ ${diffHr} ساعة`;
  return formatClockTime(timestampMs);
}

export function formatTimeStringShort(timeStr: string): string {
  const parts = String(timeStr || '00:00').split(':');
  let hours = Math.max(0, Math.min(23, parseInt(parts[0], 10) || 0));
  const minutes = String(Math.max(0, Math.min(59, parseInt(parts[1], 10) || 0))).padStart(2, '0');
  const period = hours >= 12 ? 'م' : 'ص';
  hours = hours % 12 || 12;
  return `${hours}:${minutes} ${period}`;
}

function sanitizeHabit(habit: Habit): Habit {
  const clean: Habit = { ...habit };
  // Strip legacy punishment flag if present in old Firestore/localStorage documents
  if ('punishmentTriggered' in clean) {
    delete (clean as unknown as Record<string, unknown>).punishmentTriggered;
  }
  if (clean.type === 'coffee') {
    clean.startTime = clean.startTime || '06:00';
    clean.targetTime = clean.targetTime || '18:00';
  }
  return clean;
}

export function normalizeState(raw: Partial<ImtinanState> | null | undefined, nowMs: number = Date.now()): ImtinanState {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if (!raw || !Array.isArray(raw.habits) || raw.habits.length === 0) {
    return createInitialState(now);
  }
  const hydrated: ImtinanState = {
    version: 3,
    lastActiveDate: raw.lastActiveDate || getLocalDateKey(now),
    habits: raw.habits.map(sanitizeHabit),
    leaderNotes: Array.isArray(raw.leaderNotes) ? raw.leaderNotes : [],
    points: typeof raw.points === 'number' && Number.isFinite(raw.points) ? Math.max(0, raw.points) : 0,
    lastActivityText: raw.lastActivityText || 'متصل في امتنان ✨',
    lastActivityAt: typeof raw.lastActivityAt === 'number' ? raw.lastActivityAt : now,
    settings: {
      soundEnabled: raw.settings?.soundEnabled ?? true
    }
  };
  return applyDailyRollover(hydrated, now);
}

export function getStorageKeyForUser(uid?: string | null): string {
  return uid ? `${STORAGE_KEY}_${uid}` : STORAGE_KEY;
}

export function loadLocalState(uid?: string | null, nowMs: number = Date.now()): ImtinanState {
  if (typeof window === 'undefined') {
    return createInitialState(nowMs);
  }
  try {
    const key = getStorageKeyForUser(uid);
    const raw = window.localStorage.getItem(key) || (!uid ? window.localStorage.getItem(STORAGE_KEY) : null);
    if (!raw) return createInitialState(nowMs);
    return normalizeState(JSON.parse(raw) as Partial<ImtinanState>, nowMs);
  } catch {
    return createInitialState(nowMs);
  }
}

export function saveLocalState(state: ImtinanState, uid?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getStorageKeyForUser(uid), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}
