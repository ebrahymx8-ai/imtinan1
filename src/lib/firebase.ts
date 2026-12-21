import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import {
  getFirestore,
  initializeFirestore,
  type Firestore
} from 'firebase/firestore';

function cleanEnv(value?: string): string {
  if (!value) return '';
  return value
    .replace(/[\r\n]/g, '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

const DEFAULT_IMTINAN_CONFIG = {
  authDomain: 'imtinan1.firebaseapp.com',
  projectId: 'imtinan1',
  storageBucket: 'imtinan1.firebasestorage.app',
  messagingSenderId: '112058049305',
  appId: '1:112058049305:web:d392ac331df76806625b88'
} as const;

const STALE_UNRELATED_PROJECTS = new Set(['asyilat-wizaria']);

const rawProjectId = cleanEnv(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID);
const hasValidEnvProject = Boolean(rawProjectId) && !STALE_UNRELATED_PROJECTS.has(rawProjectId);
const resolvedProjectId = hasValidEnvProject ? rawProjectId : DEFAULT_IMTINAN_CONFIG.projectId;

export const firebaseConfig = {
  apiKey: cleanEnv(process.env.NEXT_PUBLIC_FIREBASE_API_KEY) || 'imtinan-firestore-client',
  authDomain:
    (hasValidEnvProject && cleanEnv(process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN)) ||
    `${resolvedProjectId}.firebaseapp.com`,
  projectId: resolvedProjectId,
  storageBucket:
    (hasValidEnvProject && cleanEnv(process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET)) ||
    `${resolvedProjectId}.firebasestorage.app`,
  messagingSenderId:
    (hasValidEnvProject && cleanEnv(process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID)) ||
    DEFAULT_IMTINAN_CONFIG.messagingSenderId,
  appId:
    (hasValidEnvProject && cleanEnv(process.env.NEXT_PUBLIC_FIREBASE_APP_ID)) ||
    DEFAULT_IMTINAN_CONFIG.appId
};

export const LEADER_PIN = cleanEnv(process.env.NEXT_PUBLIC_LEADER_PIN) || '2026';

export function isFirebaseConfigured(): boolean {
  return Boolean(firebaseConfig.projectId);
}

export function verifyLeaderPin(inputPin: string): boolean {
  return inputPin.trim() === LEADER_PIN;
}

export function formatFirestoreError(err: unknown): { code: string; message: string } {
  if (typeof err === 'object' && err !== null) {
    const code = 'code' in err && err.code ? String(err.code) : 'firestore/error';
    const message =
      'message' in err && err.message ? String(err.message) : 'تعذّر الاتصال بقاعدة بيانات Firestore';
    return { code, message };
  }
  return {
    code: 'firestore/unknown',
    message: typeof err === 'string' && err ? err : 'حدث خطأ غير معروف أثناء المزامنة مع Firestore'
  };
}

let cachedApp: FirebaseApp | null = null;
let cachedDb: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp | null {
  if (!isFirebaseConfigured()) return null;
  if (cachedApp) return cachedApp;
  cachedApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  return cachedApp;
}

export function getFirebaseDb(): Firestore | null {
  if (typeof window === 'undefined') return null;
  const app = getFirebaseApp();
  if (!app) return null;
  if (!cachedDb) {
    try {
      cachedDb = initializeFirestore(app, {
        experimentalAutoDetectLongPolling: true
      });
    } catch {
      cachedDb = getFirestore(app);
    }
  }
  return cachedDb;
}
