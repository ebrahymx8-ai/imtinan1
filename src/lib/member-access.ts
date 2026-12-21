import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  type Unsubscribe
} from 'firebase/firestore';
import { getFirebaseDb } from './firebase';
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
  requestedAtMs: number;
  updatedAtMs: number;
  rejoinRequested?: boolean;
}

/**
 * Normalizes Arabic/Latin names for consistent Firestore doc IDs under `memberAccess/{normalizedName}`.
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
    requestedAtMs: typeof data.requestedAtMs === 'number' ? data.requestedAtMs : Date.now(),
    updatedAtMs: typeof data.updatedAtMs === 'number' ? data.updatedAtMs : Date.now(),
    rejoinRequested: Boolean(data.rejoinRequested)
  };
}

export async function getMemberAccess(normalizedName: string): Promise<MemberAccessDoc | null> {
  const db = getFirebaseDb();
  if (!db) return null;
  const ref = doc(db, 'memberAccess', normalizedName);
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  return parseAccessDoc(snap.id, snap.data() as Partial<MemberAccessDoc>);
}

export async function checkUserDocumentExists(uid: string): Promise<boolean> {
  const db = getFirebaseDb();
  if (!db || !uid) return false;
  const snap = await getDoc(doc(db, 'users', uid));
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
 * Evaluates a member's login attempt by name:
 * - If already approved (and exists or approved by leader): enters directly.
 * - If pending: returns pending state without creating users/{uid}.
 * - If kicked: returns kicked state without creating users/{uid} (member can click Rejoin Request).
 * - If brand new: creates a pending request in memberAccess/{normalizedName} without creating users/{uid}.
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
        requestedAtMs: now,
        updatedAtMs: now
      },
      createdNewRequest: false
    };
  }

  const existing = await getMemberAccess(normalizedName);

  if (existing) {
    if (existing.status === 'approved') {
      // Ensure users/{uid} exists for approved member
      const userExists = await checkUserDocumentExists(existing.uid);
      if (!userExists) {
        await upsertDirectMemberProfile({
          uid: existing.uid,
          name: existing.name || cleanName,
          createdAtMs: existing.requestedAtMs || now
        });
      }
      return { access: existing, createdNewRequest: false };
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
    requestedAtMs: now,
    updatedAtMs: now,
    rejoinRequested: false
  };

  await setDoc(doc(db, 'memberAccess', normalizedName), {
    ...pendingDoc,
    requestedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  return { access: pendingDoc, createdNewRequest: true };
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
    requestedAtMs: now,
    updatedAtMs: now,
    rejoinRequested: true
  };

  if (db) {
    await setDoc(
      doc(db, 'memberAccess', normalizedName),
      {
        ...payload,
        requestedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
  }

  return payload;
}

/**
 * Leader approves a pending or kicked member: marks status='approved' and ensures users/{uid} exists.
 */
export async function leaderApproveMemberAccess(
  access: MemberAccessDoc
): Promise<MemberAccessDoc> {
  const db = getFirebaseDb();
  const now = Date.now();
  const uid = access.uid || generateMemberUuid();

  const updated: MemberAccessDoc = {
    ...access,
    uid,
    status: 'approved',
    rejoinRequested: false,
    updatedAtMs: now
  };

  if (db) {
    await setDoc(
      doc(db, 'memberAccess', access.normalizedName),
      {
        ...updated,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );

    const identity: LocalMemberIdentity = {
      uid,
      name: access.name,
      createdAtMs: access.requestedAtMs || now
    };
    await upsertDirectMemberProfile(identity);
  }

  return updated;
}

/**
 * Leader rejects/bans a request (or marks a member kicked in memberAccess).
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
    requestedAtMs: params.requestedAtMs || now,
    updatedAtMs: now,
    rejoinRequested: false
  };

  if (db) {
    await setDoc(
      doc(db, 'memberAccess', normalizedName),
      {
        ...updated,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
  }

  return updated;
}

/**
 * Ensures pre-existing legacy users (who already existed in users/{uid} before memberAccess was added)
 * are recorded as approved unless already marked kicked/pending.
 */
export async function ensureLegacyMemberApproved(
  identity: LocalMemberIdentity
): Promise<MemberAccessDoc> {
  const db = getFirebaseDb();
  const normalizedName = normalizeMemberName(identity.name);
  const now = Date.now();
  const docPayload: MemberAccessDoc = {
    normalizedName,
    name: identity.name,
    status: 'approved',
    uid: identity.uid,
    requestedAtMs: identity.createdAtMs || now,
    updatedAtMs: now,
    rejoinRequested: false
  };

  if (db) {
    await setDoc(
      doc(db, 'memberAccess', normalizedName),
      {
        ...docPayload,
        requestedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
  }

  return docPayload;
}
