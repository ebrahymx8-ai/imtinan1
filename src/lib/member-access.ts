import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Unsubscribe
} from 'firebase/firestore';
import { firebaseConfig, getFirebaseDb } from './firebase';
import {
  generateMemberUuid,
  upsertDirectMemberProfile,
  type LocalMemberIdentity
} from './firestore-sync';

export type MemberAccessStatus = 'pending' | 'approved' | 'kicked';

export interface MemberAccessDoc {
  normalizedName: string;
  name: string;
  status: MemberAccessStatus;
  uid: string;
  accessCode: string | null;
  requestedAtMs: number;
  updatedAtMs: number;
  rejoinRequested?: boolean;
}

const FIRESTORE_TIMEOUT_MS = 8000;

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number = FIRESTORE_TIMEOUT_MS,
  timeoutMessage: string = 'انتهت مهلة الاتصال بقاعدة البيانات (8 ثوانٍ) — تأكدي من اتصال الإنترنت وحاولي مجدداً.'
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, ms);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Unified name normalizer shared across NameEntryGate, ImtinanTracker, LeaderDashboard & API routes.
 */
export function normalizeMemberName(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ـ/g, '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\//g, '-')
    .trim();

  return cleaned || 'member';
}

export const normalizeName = normalizeMemberName;

export function isValidAccessCode(code?: string | null): boolean {
  return typeof code === 'string' && /^\d{4}$/.test(code.trim());
}

function parseAccessDoc(
  id: string,
  data: Partial<MemberAccessDoc>
): MemberAccessDoc {
  const status: MemberAccessStatus =
    data.status === 'approved' || data.status === 'kicked' || data.status === 'pending'
      ? data.status
      : 'pending';
  return {
    normalizedName: data.normalizedName || id,
    name: data.name || id,
    status,
    uid: data.uid || generateMemberUuid(),
    accessCode: isValidAccessCode(data.accessCode) ? data.accessCode!.trim() : null,
    requestedAtMs: typeof data.requestedAtMs === 'number' ? data.requestedAtMs : Date.now(),
    updatedAtMs: typeof data.updatedAtMs === 'number' ? data.updatedAtMs : Date.now(),
    rejoinRequested: Boolean(data.rejoinRequested)
  };
}

/**
 * Direct REST fallback for reading memberAccess/{normalizedName} if Firestore SDK WebChannel stalls on mobile.
 */
async function getMemberAccessViaRest(normalizedName: string): Promise<MemberAccessDoc | null> {
  const projectId = firebaseConfig.projectId || 'imtinan1';
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/memberAccess/${encodeURIComponent(normalizedName)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, { method: 'GET', cache: 'no-store', signal: controller.signal });
    if (res.status === 404) return null;
    if (!res.ok) return null;
    const raw = (await res.json()) as {
      fields?: Record<
        string,
        { stringValue?: string; integerValue?: string; booleanValue?: boolean; nullValue?: null }
      >;
    };
    const f = raw.fields;
    if (!f) return null;
    return parseAccessDoc(normalizedName, {
      normalizedName: f.normalizedName?.stringValue || normalizedName,
      name: f.name?.stringValue || normalizedName,
      status: (f.status?.stringValue as MemberAccessStatus) || 'pending',
      uid: f.uid?.stringValue || generateMemberUuid(),
      accessCode: f.accessCode?.stringValue || null,
      requestedAtMs: f.requestedAtMs?.integerValue ? Number(f.requestedAtMs.integerValue) : Date.now(),
      updatedAtMs: f.updatedAtMs?.integerValue ? Number(f.updatedAtMs.integerValue) : Date.now(),
      rejoinRequested: Boolean(f.rejoinRequested?.booleanValue)
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getMemberAccess(normalizedName: string): Promise<MemberAccessDoc | null> {
  const db = getFirebaseDb();
  if (!db) return null;
  const ref = doc(db, 'memberAccess', normalizedName);
  try {
    const snap = await withTimeout(getDoc(ref), FIRESTORE_TIMEOUT_MS);
    if (!snap.exists()) return null;
    return parseAccessDoc(snap.id, snap.data() as Partial<MemberAccessDoc>);
  } catch (err) {
    // Fallback to REST read once before surfacing timeout/connection error
    const restResult = await getMemberAccessViaRest(normalizedName);
    if (restResult !== null) return restResult;
    throw err;
  }
}

export async function checkUserDocumentExists(uid: string): Promise<boolean> {
  const db = getFirebaseDb();
  if (!db || !uid) return false;
  const snap = await withTimeout(getDoc(doc(db, 'users', uid)), FIRESTORE_TIMEOUT_MS);
  return snap.exists();
}

export function subscribeMemberAccess(
  normalizedName: string,
  onData: (access: MemberAccessDoc | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  if (!db || !normalizedName) {
    onData(null);
    return () => {};
  }

  return onSnapshot(
    doc(db, 'memberAccess', normalizedName),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData(parseAccessDoc(snap.id, snap.data() as Partial<MemberAccessDoc>));
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export function subscribeAllMemberAccess(
  onData: (items: MemberAccessDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  if (!db) {
    onData([]);
    return () => {};
  }

  return onSnapshot(
    collection(db, 'memberAccess'),
    (snap) => {
      const list = snap.docs.map((d) =>
        parseAccessDoc(d.id, d.data() as Partial<MemberAccessDoc>)
      );
      list.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      onData(list);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

/**
 * Generates a unique 4-digit access code (1000-9999) not used by any currently approved member.
 */
export async function generateUniqueAccessCode(excludeNormalizedName?: string): Promise<string> {
  const usedCodes = new Set<string>();
  const db = getFirebaseDb();

  if (db) {
    try {
      const snap = await withTimeout(
        getDocs(query(collection(db, 'memberAccess'), where('status', '==', 'approved'))),
        FIRESTORE_TIMEOUT_MS
      );
      snap.docs.forEach((d) => {
        if (excludeNormalizedName && d.id === excludeNormalizedName) return;
        const data = d.data() as Partial<MemberAccessDoc>;
        if (isValidAccessCode(data.accessCode)) {
          usedCodes.add(data.accessCode!.trim());
        }
      });
    } catch {
      // Fallback to random 4-digit code if query fails
    }
  }

  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = String(Math.floor(1000 + Math.random() * 9000));
    if (!usedCodes.has(candidate)) {
      return candidate;
    }
  }

  return String(Math.floor(1000 + Math.random() * 9000));
}

/**
 * Evaluates a member's login attempt by name (with 8s timeout protection).
 */
export async function evaluateOrRequestMemberAccess(
  rawName: string,
  preferredUid?: string
): Promise<{
  access: MemberAccessDoc;
  createdNewRequest: boolean;
}> {
  const db = getFirebaseDb();
  const cleanName = rawName.trim() || 'مشتركة امتنان';
  const normalizedName = normalizeMemberName(cleanName);
  const now = Date.now();

  if (!db) {
    const fallbackUid = preferredUid || generateMemberUuid();
    return {
      access: {
        normalizedName,
        name: cleanName,
        status: 'approved',
        uid: fallbackUid,
        accessCode: String(Math.floor(1000 + Math.random() * 9000)),
        requestedAtMs: now,
        updatedAtMs: now
      },
      createdNewRequest: false
    };
  }

  const existing = await getMemberAccess(normalizedName);

  if (existing) {
    if (existing.status === 'approved') {
      const resolvedCode =
        existing.accessCode || (await generateUniqueAccessCode(existing.normalizedName));
      const updatedExisting: MemberAccessDoc = {
        ...existing,
        accessCode: resolvedCode
      };

      if (!existing.accessCode) {
        await withTimeout(
          setDoc(
            doc(db, 'memberAccess', existing.normalizedName),
            { accessCode: resolvedCode, updatedAtMs: now, updatedAt: serverTimestamp() },
            { merge: true }
          )
        );
      }

      const userExists = await checkUserDocumentExists(existing.uid);
      if (!userExists || !existing.accessCode) {
        await withTimeout(
          upsertDirectMemberProfile({
            uid: existing.uid,
            name: existing.name || cleanName,
            accessCode: resolvedCode,
            createdAtMs: existing.requestedAtMs || now
          })
        );
      }
      return { access: updatedExisting, createdNewRequest: false };
    }

    // Either 'pending' or 'kicked' — do NOT create users/{uid}
    return { access: existing, createdNewRequest: false };
  }

  // Brand-new name: create a pending join request in memberAccess/{normalizedName}
  const uid = preferredUid || generateMemberUuid();
  const pendingDoc: MemberAccessDoc = {
    normalizedName,
    name: cleanName,
    status: 'pending',
    uid,
    accessCode: null,
    requestedAtMs: now,
    updatedAtMs: now,
    rejoinRequested: false
  };

  await withTimeout(
    setDoc(doc(db, 'memberAccess', normalizedName), {
      ...pendingDoc,
      requestedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    })
  );

  return { access: pendingDoc, createdNewRequest: true };
}

/**
 * Looks up a 4-digit access code in Firestore (`memberAccess` and fallback `users`).
 */
export async function signInWithAccessCode(
  rawCode: string
): Promise<
  | { ok: true; access: MemberAccessDoc }
  | { ok: false; reason: 'invalid_format' | 'not_found' | 'kicked' | 'not_approved'; message: string; access?: MemberAccessDoc }
> {
  const code = rawCode.trim();
  if (!isValidAccessCode(code)) {
    return {
      ok: false,
      reason: 'invalid_format',
      message: 'يرجى إدخال رمز دخول صحيح مكوّن من 4 أرقام فقط.'
    };
  }

  const db = getFirebaseDb();
  if (!db) {
    return {
      ok: false,
      reason: 'not_found',
      message: 'تعذّر الاتصال بقاعدة البيانات حالياً.'
    };
  }

  const accessSnap = await withTimeout(
    getDocs(query(collection(db, 'memberAccess'), where('accessCode', '==', code))),
    FIRESTORE_TIMEOUT_MS
  );

  if (!accessSnap.empty) {
    const matchedDoc = accessSnap.docs[0];
    const access = parseAccessDoc(matchedDoc.id, matchedDoc.data() as Partial<MemberAccessDoc>);

    if (access.status === 'kicked') {
      return {
        ok: false,
        reason: 'kicked',
        access,
        message: 'تم استبعاد هذا الحساب ولا يمكن الدخول بهذا الرمز — يتطلب موافقة الليدر من جديد.'
      };
    }

    if (access.status !== 'approved') {
      return {
        ok: false,
        reason: 'not_approved',
        access,
        message: 'هذا الحساب بانتظار موافقة الليدر بعد.'
      };
    }

    // Ensure users/{uid} exists with the code synced
    await withTimeout(
      upsertDirectMemberProfile({
        uid: access.uid,
        name: access.name,
        accessCode: access.accessCode || code,
        createdAtMs: access.requestedAtMs || Date.now()
      })
    );

    return { ok: true, access };
  }

  // Fallback check on users collection in case code was saved on users/{uid}
  const usersSnap = await withTimeout(
    getDocs(query(collection(db, 'users'), where('accessCode', '==', code))),
    FIRESTORE_TIMEOUT_MS
  );

  if (!usersSnap.empty) {
    const userDoc = usersSnap.docs[0];
    const userData = userDoc.data() as { name?: string; createdAtMs?: number; accessCode?: string };
    const name = (userData.name || 'مشتركة امتنان').trim();
    const normalized = normalizeMemberName(name);
    const existingAccess = await getMemberAccess(normalized);

    if (existingAccess?.status === 'kicked') {
      return {
        ok: false,
        reason: 'kicked',
        access: existingAccess,
        message: 'تم استبعاد هذا الحساب — يتطلب موافقة الليدر من جديد.'
      };
    }

    const now = Date.now();
    const approvedDoc: MemberAccessDoc = {
      normalizedName: normalized,
      name,
      status: 'approved',
      uid: userDoc.id,
      accessCode: code,
      requestedAtMs: userData.createdAtMs || now,
      updatedAtMs: now,
      rejoinRequested: false
    };

    await withTimeout(
      setDoc(
        doc(db, 'memberAccess', normalized),
        { ...approvedDoc, updatedAt: serverTimestamp() },
        { merge: true }
      )
    );

    return { ok: true, access: approvedDoc };
  }

  return {
    ok: false,
    reason: 'not_found',
    message: 'رمز الدخول غير صحيح أو تم إيقافه — تأكدي من الرمز المكوّن من 4 أرقام.'
  };
}

/**
 * Transitions a kicked member's access doc to 'pending' when they click "طلب إعادة الانضمام".
 */
export async function submitRejoinRequest(params: {
  name: string;
  uid?: string;
}): Promise<MemberAccessDoc> {
  const db = getFirebaseDb();
  const cleanName = params.name.trim() || 'مشتركة امتنان';
  const normalizedName = normalizeMemberName(cleanName);
  const now = Date.now();
  const uid = params.uid || generateMemberUuid();

  const payload: MemberAccessDoc = {
    normalizedName,
    name: cleanName,
    status: 'pending',
    uid,
    accessCode: null,
    requestedAtMs: now,
    updatedAtMs: now,
    rejoinRequested: true
  };

  if (db) {
    await withTimeout(
      setDoc(
        doc(db, 'memberAccess', normalizedName),
        {
          ...payload,
          requestedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        },
        { merge: true }
      )
    );
  }

  return payload;
}

/**
 * Leader approves a pending or kicked member:
 * generates a unique 4-digit accessCode (1000-9999), saves it in memberAccess/{normalizedName} and users/{uid}.
 */
export async function leaderApproveMemberAccess(
  access: MemberAccessDoc
): Promise<MemberAccessDoc> {
  const db = getFirebaseDb();
  const now = Date.now();
  const uid = access.uid || generateMemberUuid();
  const accessCode = await generateUniqueAccessCode(access.normalizedName);

  const updated: MemberAccessDoc = {
    ...access,
    uid,
    status: 'approved',
    accessCode,
    rejoinRequested: false,
    updatedAtMs: now
  };

  if (db) {
    await withTimeout(
      setDoc(
        doc(db, 'memberAccess', access.normalizedName),
        {
          ...updated,
          updatedAt: serverTimestamp()
        },
        { merge: true }
      )
    );

    const identity: LocalMemberIdentity = {
      uid,
      name: access.name,
      accessCode,
      createdAtMs: access.requestedAtMs || now
    };
    await withTimeout(upsertDirectMemberProfile(identity));
  }

  return updated;
}

/**
 * Leader regenerates a new unique 4-digit accessCode for an approved member.
 */
export async function leaderRegenerateAccessCode(params: {
  uid: string;
  name: string;
}): Promise<{ accessCode: string; normalizedName: string }> {
  const db = getFirebaseDb();
  const cleanName = params.name.trim() || 'مشتركة امتنان';
  const normalizedName = normalizeMemberName(cleanName);
  const now = Date.now();
  const accessCode = await generateUniqueAccessCode(normalizedName);

  if (db) {
    await Promise.all([
      withTimeout(
        setDoc(
          doc(db, 'memberAccess', normalizedName),
          {
            normalizedName,
            name: cleanName,
            status: 'approved',
            uid: params.uid,
            accessCode,
            updatedAtMs: now,
            updatedAt: serverTimestamp()
          },
          { merge: true }
        )
      ),
      withTimeout(
        setDoc(
          doc(db, 'users', params.uid),
          {
            accessCode,
            updatedAtMs: now,
            updatedAt: serverTimestamp()
          },
          { merge: true }
        )
      )
    ]);
  }

  return { accessCode, normalizedName };
}

/**
 * Leader rejects/bans a request (marks status='kicked' and disables accessCode immediately).
 */
export async function leaderSetMemberKicked(params: {
  name: string;
  normalizedName?: string;
  uid?: string;
  requestedAtMs?: number;
}): Promise<MemberAccessDoc> {
  const db = getFirebaseDb();
  const normalizedName = params.normalizedName || normalizeMemberName(params.name);
  const now = Date.now();

  const updated: MemberAccessDoc = {
    normalizedName,
    name: params.name.trim() || normalizedName,
    status: 'kicked',
    uid: params.uid || generateMemberUuid(),
    accessCode: null,
    requestedAtMs: params.requestedAtMs || now,
    updatedAtMs: now,
    rejoinRequested: false
  };

  if (db) {
    await withTimeout(
      setDoc(
        doc(db, 'memberAccess', normalizedName),
        {
          ...updated,
          updatedAt: serverTimestamp()
        },
        { merge: true }
      )
    );
  }

  return updated;
}

/**
 * Ensures pre-existing legacy users get an approved memberAccess doc + a unique 4-digit accessCode.
 */
export async function ensureLegacyMemberApproved(
  identity: LocalMemberIdentity
): Promise<MemberAccessDoc> {
  const db = getFirebaseDb();
  const normalizedName = normalizeMemberName(identity.name);
  const now = Date.now();
  const accessCode =
    identity.accessCode && isValidAccessCode(identity.accessCode)
      ? identity.accessCode
      : await generateUniqueAccessCode(normalizedName);

  const docPayload: MemberAccessDoc = {
    normalizedName,
    name: identity.name,
    status: 'approved',
    uid: identity.uid,
    accessCode,
    requestedAtMs: identity.createdAtMs || now,
    updatedAtMs: now,
    rejoinRequested: false
  };

  if (db) {
    await Promise.all([
      withTimeout(
        setDoc(
          doc(db, 'memberAccess', normalizedName),
          {
            ...docPayload,
            requestedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          },
          { merge: true }
        )
      ),
      withTimeout(
        setDoc(
          doc(db, 'users', identity.uid),
          {
            accessCode,
            updatedAtMs: now,
            updatedAt: serverTimestamp()
          },
          { merge: true }
        )
      )
    ]);
  }

  return docPayload;
}
