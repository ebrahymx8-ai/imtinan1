import { createHash } from 'node:crypto';
import { firebaseConfig } from './firebase';
import { normalizeMemberName } from './member-access';

export interface StoredPushSubscription {
  subId: string;
  uid: string;
  endpoint: string;
  expirationTime: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  userAgent?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

interface FirestoreStringValue {
  stringValue: string;
}
interface FirestoreIntegerValue {
  integerValue: string;
}
interface FirestoreBooleanValue {
  booleanValue: boolean;
}
interface FirestoreNullValue {
  nullValue: null;
}
interface FirestoreMapValue {
  mapValue: {
    fields?: Record<string, FirestoreValue>;
  };
}
type FirestoreValue =
  | FirestoreStringValue
  | FirestoreIntegerValue
  | FirestoreBooleanValue
  | FirestoreNullValue
  | FirestoreMapValue;

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
}

function getBaseUrl(): string {
  const projectId = firebaseConfig.projectId || 'imtinan1';
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
}

export function getSubscriptionDocId(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex').slice(0, 32);
}

function readStringField(fields: Record<string, FirestoreValue> | undefined, key: string): string {
  const val = fields?.[key];
  if (val && 'stringValue' in val) return val.stringValue;
  return '';
}

function readIntField(
  fields: Record<string, FirestoreValue> | undefined,
  key: string
): number | null {
  const val = fields?.[key];
  if (val && 'integerValue' in val) {
    const parsed = Number(val.integerValue);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseSubscriptionDoc(doc: FirestoreDocument, fallbackUid: string): StoredPushSubscription | null {
  const fields = doc.fields;
  if (!fields) return null;
  const endpoint = readStringField(fields, 'endpoint');
  const keysField = fields.keys;
  const keyMap = keysField && 'mapValue' in keysField ? keysField.mapValue.fields : undefined;
  const p256dh = readStringField(keyMap, 'p256dh');
  const auth = readStringField(keyMap, 'auth');

  if (!endpoint || !p256dh || !auth) return null;

  const docNameParts = (doc.name || '').split('/');
  const subId = docNameParts[docNameParts.length - 1] || getSubscriptionDocId(endpoint);

  return {
    subId,
    uid: readStringField(fields, 'uid') || fallbackUid,
    endpoint,
    expirationTime: readIntField(fields, 'expirationTime'),
    keys: { p256dh, auth },
    userAgent: readStringField(fields, 'userAgent') || undefined,
    createdAtMs: readIntField(fields, 'createdAtMs') || Date.now(),
    updatedAtMs: readIntField(fields, 'updatedAtMs') || Date.now()
  };
}

export async function savePushSubscriptionToFirestore(params: {
  uid: string;
  memberName?: string;
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
  userAgent?: string;
}): Promise<{ subId: string; projectId: string }> {
  const now = Date.now();
  const subId = getSubscriptionDocId(params.endpoint);
  const safeUid = encodeURIComponent(params.uid);
  const safeSubId = encodeURIComponent(subId);
  const baseUrl = getBaseUrl();

  const subDocUrl = `${baseUrl}/users/${safeUid}/pushSubscriptions/${safeSubId}`;
  const subPayload: { fields: Record<string, FirestoreValue> } = {
    fields: {
      uid: { stringValue: params.uid },
      endpoint: { stringValue: params.endpoint },
      expirationTime:
        typeof params.expirationTime === 'number'
          ? { integerValue: String(Math.floor(params.expirationTime)) }
          : { nullValue: null },
      keys: {
        mapValue: {
          fields: {
            p256dh: { stringValue: params.keys.p256dh },
            auth: { stringValue: params.keys.auth }
          }
        }
      },
      userAgent: { stringValue: (params.userAgent || '').slice(0, 300) },
      createdAtMs: { integerValue: String(now) },
      updatedAtMs: { integerValue: String(now) }
    }
  };

  const res = await fetch(subDocUrl, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(subPayload)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore savePushSubscription failed (${res.status}): ${errText}`);
  }

  // Mark pushEnabled on parent users/{uid} document without overwriting other fields
  // For the dedicated 'leader' subscription namespace, skip creating a member row doc
  if (params.uid !== 'leader') {
    const userPatchUrl = `${baseUrl}/users/${safeUid}?updateMask.fieldPaths=pushEnabled&updateMask.fieldPaths=pushUpdatedAtMs${
      params.memberName ? '&updateMask.fieldPaths=name' : ''
    }`;
    const userFields: Record<string, FirestoreValue> = {
      pushEnabled: { booleanValue: true },
      pushUpdatedAtMs: { integerValue: String(now) }
    };
    if (params.memberName) {
      userFields.name = { stringValue: params.memberName.trim() };
    }

    await fetch(userPatchUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: userFields })
    }).catch(() => {});
  }

  return { subId, projectId: firebaseConfig.projectId };
}

export async function listUserPushSubscriptions(uid: string): Promise<StoredPushSubscription[]> {
  const safeUid = encodeURIComponent(uid);
  const url = `${getBaseUrl()}/users/${safeUid}/pushSubscriptions?pageSize=100`;

  const res = await fetch(url, { method: 'GET', cache: 'no-store' });
  if (res.status === 404) return [];
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore listUserPushSubscriptions failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { documents?: FirestoreDocument[] };
  if (!Array.isArray(data.documents)) return [];

  return data.documents
    .map((doc) => parseSubscriptionDoc(doc, uid))
    .filter((item): item is StoredPushSubscription => item !== null);
}

export async function deletePushSubscription(uid: string, subId: string): Promise<void> {
  const safeUid = encodeURIComponent(uid);
  const safeSubId = encodeURIComponent(subId);
  const url = `${getBaseUrl()}/users/${safeUid}/pushSubscriptions/${safeSubId}`;
  await fetch(url, { method: 'DELETE' }).catch(() => {});
}

export async function listAllUserIdsFromFirestore(): Promise<string[]> {
  const url = `${getBaseUrl()}/users?pageSize=200`;
  const res = await fetch(url, { method: 'GET', cache: 'no-store' });
  if (res.status === 404) return [];
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore listAllUserIds failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { documents?: FirestoreDocument[] };
  if (!Array.isArray(data.documents)) return [];

  return data.documents
    .map((doc) => {
      const parts = (doc.name || '').split('/');
      return parts[parts.length - 1] || '';
    })
    .filter((id) => Boolean(id) && id !== 'leader');
}

async function deleteAllDocsInSubcollection(uid: string, subcollection: string): Promise<number> {
  const safeUid = encodeURIComponent(uid);
  const safeSub = encodeURIComponent(subcollection);
  const baseUrl = getBaseUrl();
  let deleted = 0;

  // Paginate up to 10 pages (1000 docs) to ensure subcollection is completely emptied
  for (let page = 0; page < 10; page += 1) {
    const listUrl = `${baseUrl}/users/${safeUid}/${safeSub}?pageSize=100`;
    const listRes = await fetch(listUrl, { method: 'GET', cache: 'no-store' });
    if (listRes.status === 404) break;
    if (!listRes.ok) {
      const errText = await listRes.text();
      throw new Error(`Failed listing ${subcollection} (${listRes.status}): ${errText}`);
    }

    const data = (await listRes.json()) as { documents?: FirestoreDocument[] };
    const docs = Array.isArray(data.documents) ? data.documents : [];
    if (docs.length === 0) break;

    await Promise.all(
      docs.map(async (doc) => {
        if (!doc.name) return;
        const delUrl = `https://firestore.googleapis.com/v1/${doc.name}`;
        const delRes = await fetch(delUrl, { method: 'DELETE' });
        if (delRes.ok || delRes.status === 404) {
          deleted += 1;
        }
      })
    );

    if (docs.length < 100) break;
  }

  return deleted;
}

export async function markMemberAccessKickedInFirestore(params: {
  name: string;
  uid: string;
}): Promise<{ normalizedName: string }> {
  const cleanName = params.name.trim() || 'مشتركة امتنان';
  const normalizedName = normalizeMemberName(cleanName);
  const now = Date.now();
  const url = `${getBaseUrl()}/memberAccess/${encodeURIComponent(normalizedName)}`;

  const payload: { fields: Record<string, FirestoreValue> } = {
    fields: {
      normalizedName: { stringValue: normalizedName },
      name: { stringValue: cleanName },
      status: { stringValue: 'kicked' },
      uid: { stringValue: params.uid },
      accessCode: { nullValue: null },
      rejoinRequested: { booleanValue: false },
      requestedAtMs: { integerValue: String(now) },
      updatedAtMs: { integerValue: String(now) }
    }
  };

  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed updating memberAccess/${normalizedName} (${res.status}): ${errText}`);
  }

  return { normalizedName };
}

export async function deleteMemberCompletely(
  uid: string,
  fallbackName?: string
): Promise<{
  deletedPushSubscriptions: number;
  deletedDays: number;
  deletedLogs: number;
  kickedNormalizedName: string | null;
}> {
  const safeUid = encodeURIComponent(uid);
  const userUrl = `${getBaseUrl()}/users/${safeUid}`;

  // Read member's name before deletion so we can mark memberAccess/{normalizedName} as 'kicked'
  let resolvedName = (fallbackName || '').trim();
  try {
    const userSnapRes = await fetch(userUrl, { method: 'GET', cache: 'no-store' });
    if (userSnapRes.ok) {
      const docData = (await userSnapRes.json()) as FirestoreDocument;
      const docName = readStringField(docData.fields, 'name');
      if (docName) resolvedName = docName;
    }
  } catch {
    // Use fallbackName if read fails
  }

  const [deletedPushSubscriptions, deletedDays, deletedLogs] = await Promise.all([
    deleteAllDocsInSubcollection(uid, 'pushSubscriptions'),
    deleteAllDocsInSubcollection(uid, 'days'),
    deleteAllDocsInSubcollection(uid, 'logs')
  ]);

  const res = await fetch(userUrl, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) {
    const errText = await res.text();
    throw new Error(`Failed deleting users/${uid} (${res.status}): ${errText}`);
  }

  let kickedNormalizedName: string | null = null;
  if (resolvedName) {
    const kicked = await markMemberAccessKickedInFirestore({
      name: resolvedName,
      uid
    });
    kickedNormalizedName = kicked.normalizedName;
  }

  return { deletedPushSubscriptions, deletedDays, deletedLogs, kickedNormalizedName };
}
