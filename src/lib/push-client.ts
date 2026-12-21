'use client';

export function isIosDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isClassicIos = /iPad|iPhone|iPod/i.test(ua);
  const isIpadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return isClassicIos || isIpadOs;
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  const byDisplayMode =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  return Boolean(byDisplayMode || nav.standalone === true);
}

export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const cleaned = base64String.trim();
  const padding = '='.repeat((4 - (cleaned.length % 4)) % 4);
  const base64 = (cleaned + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function registerImtinanServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return reg;
  } catch (err) {
    console.error('[Imtinan SW register error]', err);
    return null;
  }
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  try {
    const reg =
      (await navigator.serviceWorker.getRegistration('/')) ||
      (await registerImtinanServiceWorker());
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export const IOS_PUSH_GUIDE_MESSAGE =
  'لتصلك الإشعارات على الآيفون، أضف التطبيق للشاشة الرئيسية: زر المشاركة ⬆️ ← إضافة إلى الصفحة الرئيسية، ثم افتحه من الأيقونة واضغط تفعيل الإشعارات';

export interface SubscribePushResult {
  ok: boolean;
  permission: NotificationPermission | 'unsupported';
  needsIosHomeScreen?: boolean;
  message: string;
}

export async function subscribeUserToWebPush(params: {
  uid: string;
  memberName: string;
}): Promise<SubscribePushResult> {
  if (typeof window === 'undefined') {
    return {
      ok: false,
      permission: 'unsupported',
      message: 'هذا المتصفح لا يدعم الإشعارات.'
    };
  }

  // On iOS Safari (outside Home Screen PWA), Notification API is unavailable — show install guide
  if (isIosDevice() && !isStandalonePwa()) {
    return {
      ok: false,
      permission: 'Notification' in window ? Notification.permission : 'unsupported',
      needsIosHomeScreen: true,
      message: IOS_PUSH_GUIDE_MESSAGE
    };
  }

  if (!('Notification' in window)) {
    return {
      ok: false,
      permission: 'unsupported',
      message: 'هذا المتصفح لا يدعم الإشعارات.'
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      message:
        permission === 'denied'
          ? 'تم رفض إذن الإشعارات — يمكنكِ تفعيلها من إعدادات المتصفح أو الجهاز.'
          : 'لم يتم منح إذن الإشعارات.'
    };
  }

  if (!isWebPushSupported()) {
    return {
      ok: true,
      permission,
      message: 'تم تفعيل تنبيهات المتصفح، لكن Web Push غير مدعوم على هذا الجهاز.'
    };
  }

  const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '').trim();
  if (!vapidPublicKey) {
    return {
      ok: false,
      permission,
      message:
        'تم منح إذن الإشعارات، لكن متغير NEXT_PUBLIC_VAPID_PUBLIC_KEY غير مضبوط في Vercel بعد.'
    };
  }

  const reg = await registerImtinanServiceWorker();
  if (!reg) {
    return {
      ok: false,
      permission,
      message: 'تعذّر تسجيل Service Worker (/sw.js).'
    };
  }

  const readyReg = await navigator.serviceWorker.ready;
  let subscription = await readyReg.pushManager.getSubscription();

  if (!subscription) {
    subscription = await readyReg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey)
    });
  }

  const subJson = subscription.toJSON();
  const res = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uid: params.uid,
      memberName: params.memberName,
      subscription: subJson,
      userAgent: navigator.userAgent || ''
    })
  });

  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !body.ok) {
    return {
      ok: false,
      permission,
      message: body.error || `تعذّر حفظ اشتراك الإشعارات (${res.status}).`
    };
  }

  return {
    ok: true,
    permission,
    message: 'تم تفعيل الإشعارات الفورية بنجاح 🔔✨'
  };
}

/**
 * Fire-and-forget helper to send a Web Push notification to the Leader's device(s).
 * Never blocks or throws in member UI even if push delivery fails, while logging errors clearly.
 */
export function notifyLeader(eventTitle: string, eventBody: string): void {
  if (typeof window === 'undefined') return;
  const title = eventTitle.trim();
  const body = eventBody.trim();
  if (!title && !body) return;

  try {
    void fetch('/api/push/notify-leader', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, body })
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          sent?: number;
          totalSubscriptions?: number;
          error?: string;
          message?: string;
        };
        if (!res.ok || !data.ok) {
          console.error('[Imtinan notifyLeader] Request failed:', res.status, data);
        } else if (data.totalSubscriptions === 0) {
          console.error(
            '[Imtinan notifyLeader] No leader pushSubscriptions found in Firestore (users/leader/pushSubscriptions):',
            data.message || data
          );
        }
      })
      .catch((err) => {
        console.error('[Imtinan notifyLeader] Network error:', err);
      });
  } catch (err) {
    console.error('[Imtinan notifyLeader] Unexpected error:', err);
  }
}
