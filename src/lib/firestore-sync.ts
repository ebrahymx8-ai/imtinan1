import {
  addDoc,
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  type Unsubscribe
} from 'firebase/firestore';
import { getFirebaseDb } from './firebase';
import {
  clearActivePunishment,
  clearAllActivePunishments,
  createInitialState,
  getDailyProgress,
  getLocalDateKey,
  normalizeState,
  type ActivityLogEntry,
  type Habit,
  type ImtinanState,
  type LeaderNote,
  type PunishmentRecord
} from './imtinan-logic';

export interface LocalMemberIdentity {
  uid: string;
  name: string;
  accessCode?: string | null;
  createdAtMs: number;
}

export interface TodaySummarySnapshot {
  dateKey: string;
  completionPercentage: number;
  completedCount: number;
  totalCount: number;
  points: number;
  habits: Habit[];
  activePunishments: PunishmentRecord[];
  coffeeBanUntil: number | null;
  leaderNotes: LeaderNote[];
  lastActivityText: string;
  lastActivityAt: number;
}

export interface UserProfileDoc {
  uid: string;
  name: string;
  accessCode?: string | null;
  points: number;
  createdAtMs: number;
  updatedAtMs: number;
  todayKey?: string;
  todaySummary?: TodaySummarySnapshot;
}

export interface DayDocument {
  dateKey: string;
  habits: Habit[];
  punishments: string[];
  activePunishments: PunishmentRecord[];
  coffeeBanUntil: number | null;
  leaderNotes: LeaderNote[];
  points: number;
  lastActivityText: string;
  lastActivityAt: number;
  settings: { soundEnabled: boolean };
  progress: { completed: number; total: number; percentage: number };
  updatedAtMs: number;
}

const MEMBER_IDENTITY_STORAGE_KEY = 'imtinan_member_identity_v1';

function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function generateMemberUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function loadLocalMemberIdentity(): LocalMemberIdentity | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(MEMBER_IDENTITY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalMemberIdentity>;
    if (!parsed || typeof parsed.uid !== 'string' || !parsed.uid.trim()) return null;
    return {
      uid: parsed.uid.trim(),
      name: (parsed.name || 'مشتركة امتنان').trim(),
      accessCode: typeof parsed.accessCode === 'string' ? parsed.accessCode.trim() : null,
      createdAtMs: typeof parsed.createdAtMs === 'number' ? parsed.createdAtMs : Date.now()
    };
  } catch {
    return null;
  }
}

export function saveLocalMemberIdentity(identity: LocalMemberIdentity): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MEMBER_IDENTITY_STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLocalMemberIdentity(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(MEMBER_IDENTITY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function buildTodaySummary(state: ImtinanState, dateKey: string): TodaySummarySnapshot {
  const progress = getDailyProgress(state.habits);
  return {
    dateKey,
    completionPercentage: progress.percentage,
    completedCount: progress.completed,
    totalCount: progress.total,
    points: state.points || 0,
    habits: state.habits,
    activePunishments: state.activePunishments || [],
    coffeeBanUntil: state.coffeeBanUntil ?? null,
    leaderNotes: state.leaderNotes || [],
    lastActivityText: state.lastActivityText || 'متصل في امتنان ✨',
    lastActivityAt: state.lastActivityAt || Date.now()
  };
}

export async function upsertDirectMemberProfile(
  identity: LocalMemberIdentity
): Promise<UserProfileDoc> {
  const db = getFirebaseDb();
  const now = Date.now();
  const cleanName = identity.name.trim() || 'مشتركة امتنان';

  if (!db) {
    return {
      uid: identity.uid,
      name: cleanName,
      accessCode: identity.accessCode ?? null,
      points: 0,
      createdAtMs: identity.createdAtMs || now,
      updatedAtMs: now
    };
  }

  const userRef = doc(db, 'users', identity.uid);
  const existingSnap = await getDoc(userRef);
  const existingData = existingSnap.exists() ? (existingSnap.data() as Partial<UserProfileDoc>) : null;

  const profilePayload: UserProfileDoc = {
    uid: identity.uid,
    name: cleanName,
    accessCode: identity.accessCode || existingData?.accessCode || null,
    points: typeof existingData?.points === 'number' ? existingData.points : 0,
    createdAtMs: existingData?.createdAtMs || identity.createdAtMs || now,
    updatedAtMs: now
  };

  await setDoc(
    userRef,
    {
      ...profilePayload,
      createdAt: existingSnap.exists() ? existingData?.createdAtMs || serverTimestamp() : serverTimestamp(),
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );

  return profilePayload;
}

export function subscribeTodayDayState(
  uid: string,
  dateKey: string,
  onData: (state: ImtinanState | null, updatedAtMs: number) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  if (!db) {
    onData(null, 0);
    return () => {};
  }

  const dayRef = doc(db, 'users', uid, 'days', dateKey);
  return onSnapshot(
    dayRef,
    (snap) => {
      if (!snap.exists()) {
        onData(null, 0);
        return;
      }
      const raw = snap.data() as Partial<DayDocument>;
      const normalized = normalizeState(
        {
          version: 2,
          lastActiveDate: raw.dateKey || dateKey,
          habits: raw.habits,
          punishments: raw.punishments,
          activePunishments: raw.activePunishments,
          coffeeBanUntil: raw.coffeeBanUntil ?? null,
          leaderNotes: raw.leaderNotes || [],
          points: typeof raw.points === 'number' ? raw.points : 0,
          lastActivityText: raw.lastActivityText,
          lastActivityAt: raw.lastActivityAt,
          settings: raw.settings
        },
        Date.now()
      );
      onData(normalized, raw.updatedAtMs || 0);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export async function syncDayStateToCloud(
  uid: string,
  memberName: string,
  state: ImtinanState,
  logEntry?: Omit<ActivityLogEntry, 'createdAtMs'>
): Promise<void> {
  const db = getFirebaseDb();
  if (!db) return;

  const now = Date.now();
  const dateKey = state.lastActiveDate || getLocalDateKey(now);
  const progress = getDailyProgress(state.habits);
  const summary = buildTodaySummary(state, dateKey);

  const dayPayload = stripUndefined({
    dateKey,
    habits: state.habits,
    punishments: state.punishments,
    activePunishments: state.activePunishments || [],
    coffeeBanUntil: state.coffeeBanUntil ?? null,
    leaderNotes: state.leaderNotes || [],
    points: state.points || 0,
    lastActivityText: state.lastActivityText || 'تحديث المهام ✨',
    lastActivityAt: state.lastActivityAt || now,
    settings: state.settings,
    progress,
    updatedAtMs: now
  });

  const dayRef = doc(db, 'users', uid, 'days', dateKey);
  const userRef = doc(db, 'users', uid);

  const writes: Promise<unknown>[] = [
    setDoc(
      dayRef,
      {
        ...dayPayload,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    ),
    setDoc(
      userRef,
      {
        uid,
        name: memberName.trim() || 'مشتركة امتنان',
        points: state.points || 0,
        todayKey: dateKey,
        todaySummary: stripUndefined(summary),
        updatedAtMs: now,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    )
  ];

  if (logEntry) {
    const logsRef = collection(db, 'users', uid, 'logs');
    writes.push(
      addDoc(logsRef, {
        ...stripUndefined(logEntry),
        createdAtMs: now,
        createdAt: serverTimestamp()
      })
    );
  }

  await Promise.all(writes);
}

export function subscribeAllMembers(
  onData: (members: UserProfileDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  if (!db) {
    onData([]);
    return () => {};
  }

  return onSnapshot(
    collection(db, 'users'),
    (snap) => {
      const list: UserProfileDoc[] = snap.docs
        .filter((d) => d.id !== 'leader')
        .map((d) => {
          const data = d.data() as Partial<UserProfileDoc>;
          return {
            uid: d.id,
            name: data.name || 'مشتركة امتنان',
            accessCode: typeof data.accessCode === 'string' ? data.accessCode : null,
            points:
              typeof data.todaySummary?.points === 'number'
                ? data.todaySummary.points
                : typeof data.points === 'number'
                  ? data.points
                  : 0,
            createdAtMs: data.createdAtMs || Date.now(),
            updatedAtMs: data.updatedAtMs || Date.now(),
            todayKey: data.todayKey,
            todaySummary: data.todaySummary
          };
        });
      list.sort(
        (a, b) =>
          (b.todaySummary?.lastActivityAt || b.updatedAtMs) -
          (a.todaySummary?.lastActivityAt || a.updatedAtMs)
      );
      onData(list);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export function subscribeMemberLogs(
  uid: string,
  onData: (logs: ActivityLogEntry[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  if (!db) {
    onData([]);
    return () => {};
  }

  const q = query(collection(db, 'users', uid, 'logs'), orderBy('createdAtMs', 'desc'), limit(40));
  return onSnapshot(
    q,
    (snap) => {
      const entries: ActivityLogEntry[] = snap.docs.map((d) => {
        const data = d.data() as Partial<ActivityLogEntry>;
        return {
          id: d.id,
          action: data.action || 'activity',
          habitId: data.habitId ?? null,
          habitName: data.habitName ?? null,
          message: data.message || '',
          punishmentText: data.punishmentText ?? null,
          createdAtMs: data.createdAtMs || Date.now()
        };
      });
      onData(entries);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

async function readOrInitMemberTodayState(
  uid: string,
  dateKey: string
): Promise<{ state: ImtinanState; memberName: string }> {
  const db = getFirebaseDb();
  if (!db) return { state: createInitialState(), memberName: 'مشتركة امتنان' };

  const userSnap = await getDoc(doc(db, 'users', uid));
  const userData = userSnap.exists() ? (userSnap.data() as Partial<UserProfileDoc>) : null;
  const memberName = userData?.name || 'مشتركة امتنان';

  const dayRef = doc(db, 'users', uid, 'days', dateKey);
  const snap = await getDoc(dayRef);
  if (snap.exists()) {
    const raw = snap.data() as Partial<DayDocument>;
    return {
      memberName,
      state: normalizeState(
        {
          version: 2,
          lastActiveDate: raw.dateKey || dateKey,
          habits: raw.habits,
          punishments: raw.punishments,
          activePunishments: raw.activePunishments,
          coffeeBanUntil: raw.coffeeBanUntil ?? null,
          leaderNotes: raw.leaderNotes || [],
          points: typeof raw.points === 'number' ? raw.points : userData?.points || 0,
          lastActivityText: raw.lastActivityText,
          lastActivityAt: raw.lastActivityAt,
          settings: raw.settings
        },
        Date.now()
      )
    };
  }

  if (userData?.todaySummary?.habits?.length) {
    return {
      memberName,
      state: normalizeState(
        {
          version: 2,
          lastActiveDate: dateKey,
          habits: userData.todaySummary.habits,
          activePunishments: userData.todaySummary.activePunishments || [],
          coffeeBanUntil: userData.todaySummary.coffeeBanUntil ?? null,
          leaderNotes: userData.todaySummary.leaderNotes || [],
          points: userData.todaySummary.points || userData.points || 0,
          lastActivityText: userData.todaySummary.lastActivityText,
          lastActivityAt: userData.todaySummary.lastActivityAt
        },
        Date.now()
      )
    };
  }

  return { state: createInitialState(), memberName };
}

export async function leaderClearMemberPunishment(
  memberUid: string,
  punishmentId: string | 'ALL',
  leaderName: string = 'الليدر'
): Promise<void> {
  const now = Date.now();
  const dateKey = getLocalDateKey(now);
  const { state: current, memberName } = await readOrInitMemberTodayState(memberUid, dateKey);

  const updated =
    punishmentId === 'ALL'
      ? clearAllActivePunishments(current)
      : clearActivePunishment(current, punishmentId);

  const message =
    punishmentId === 'ALL'
      ? `قام الليدر (${leaderName}) بتصفير جميع العقوبات النشطة ✨`
      : `قام الليدر (${leaderName}) بإزالة عقوبة من السجل ✓`;

  const nextState: ImtinanState = {
    ...updated,
    lastActivityText: message,
    lastActivityAt: now
  };

  await syncDayStateToCloud(memberUid, memberName, nextState, {
    action: punishmentId === 'ALL' ? 'leader_reset_punishments' : 'leader_clear_punishment',
    message
  });
}

export async function leaderAddMemberNote(
  memberUid: string,
  noteText: string,
  leaderName: string = 'الليدر'
): Promise<void> {
  const trimmed = noteText.trim();
  if (!trimmed) return;

  const now = Date.now();
  const dateKey = getLocalDateKey(now);
  const { state: current, memberName } = await readOrInitMemberTodayState(memberUid, dateKey);

  const newNote: LeaderNote = {
    id: `note_${now}_${Math.random().toString(36).slice(2, 6)}`,
    text: trimmed,
    authorName: leaderName,
    authorEmail: '',
    createdAt: now
  };

  const message = `ملاحظة من الليدر: ${trimmed}`;
  const nextState: ImtinanState = {
    ...current,
    leaderNotes: [newNote, ...(current.leaderNotes || [])].slice(0, 20),
    lastActivityText: message,
    lastActivityAt: now
  };

  await syncDayStateToCloud(memberUid, memberName, nextState, {
    action: 'leader_note',
    message
  });
}
