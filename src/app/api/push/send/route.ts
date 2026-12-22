import { NextResponse } from 'next/server';
import { verifyLeaderPin } from '@/lib/firebase';
import {
  deletePushSubscription,
  listAllUserIdsFromFirestore,
  listUserPushSubscriptions,
  type StoredPushSubscription
} from '@/lib/firestore-rest';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function cleanEnv(value?: string): string {
  if (!value) return '';
  return value
    .replace(/[\r\n]/g, '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

type SelfReminderType = 'water' | 'coffee' | 'sleep';

const SELF_REMINDER_MESSAGES: Record<SelfReminderType, { title: string; body: string }> = {
  water: {
    title: '💧 تذكير بشرب الماء',
    body: 'باقي 10 دقائق على انتهاء وقت كوب الماء الحالي!'
  },
  coffee: {
    title: '☕ اقتراب وقت انتهاء القهوة',
    body: 'باقي 10 دقائق على آخر موعد لشرب القهوة (6:00 م)!'
  },
  sleep: {
    title: '🌙 اقتراب موعد النوم',
    body: 'باقي 10 دقائق على موعد النوم!'
  }
};

interface SendPushRequestBody {
  pin?: string;
  uid?: string;
  broadcast?: boolean;
  selfReminder?: boolean;
  reminderType?: SelfReminderType;
  title?: string;
  body?: string;
  url?: string;
  tag?: string;
}

export async function POST(request: Request) {
  try {
    const reqBody = (await request.json()) as SendPushRequestBody;
    const isSelfReminder = Boolean(reqBody.selfReminder) && Boolean((reqBody.uid || '').trim()) && !reqBody.broadcast;

    if (!isSelfReminder && (!reqBody.pin || !verifyLeaderPin(reqBody.pin))) {
      return NextResponse.json(
        { ok: false, error: 'الرمز السري (PIN) غير صحيح أو مفقود.' },
        { status: 401 }
      );
    }

    const vapidPublicKey = cleanEnv(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY);
    const vapidPrivateKey = cleanEnv(process.env.VAPID_PRIVATE_KEY);
    const vapidSubject = cleanEnv(process.env.VAPID_SUBJECT) || 'mailto:admin@imtinan.app';

    if (!vapidPublicKey || !vapidPrivateKey) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'مفاتيح VAPID غير مضبوطة في متغيرات البيئة (NEXT_PUBLIC_VAPID_PUBLIC_KEY و VAPID_PRIVATE_KEY و VAPID_SUBJECT).'
        },
        { status: 500 }
      );
    }

    const { setVapidDetails, sendNotification } = await import('web-push');
    setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

    const targetUid = (reqBody.uid || '').trim();
    const isBroadcast = Boolean(reqBody.broadcast) || !targetUid;

    let subscriptions: StoredPushSubscription[] = [];
    if (isBroadcast) {
      const allUids = await listAllUserIdsFromFirestore();
      const nested = await Promise.all(allUids.map((id) => listUserPushSubscriptions(id)));
      subscriptions = nested.flat();
    } else {
      subscriptions = await listUserPushSubscriptions(targetUid);
    }

    if (subscriptions.length === 0) {
      return NextResponse.json({
        ok: true,
        sent: 0,
        failed: 0,
        removedExpired: 0,
        totalSubscriptions: 0,
        message: isBroadcast
          ? 'لا توجد أجهزة مفعّلة للإشعارات حالياً بين المشتركين.'
          : 'هذا المشترك لم يفعّل الإشعارات على جهازه بعد.'
      });
    }

    const reminderKind: SelfReminderType =
      reqBody.reminderType === 'coffee' || reqBody.reminderType === 'sleep'
        ? reqBody.reminderType
        : 'water';
    const reminderContent = SELF_REMINDER_MESSAGES[reminderKind];

    const title = isSelfReminder
      ? reminderContent.title
      : (reqBody.title || '').trim() || 'تذكير لطيف من امتنان 🌸';
    const messageBody = isSelfReminder
      ? reminderContent.body
      : (reqBody.body || '').trim() || 'لا تنسي متابعة عاداتكِ اليومية وإنجاز مهامكِ يا جميلة ✨';
    const targetUrl = isSelfReminder
      ? '/'
      : typeof reqBody.url === 'string' && reqBody.url.startsWith('/')
        ? reqBody.url
        : '/';

    const payload = JSON.stringify({
      title,
      body: messageBody,
      url: targetUrl,
      icon: '/assets/icon-192.png',
      badge: '/assets/icon-192.png',
      tag: (reqBody.tag || '').trim() || `imtinan-${Date.now()}`
    });

    let sent = 0;
    let failed = 0;
    let removedExpired = 0;
    const deliveredMemberIds = new Set<string>();
    const errors: string[] = [];

    await Promise.all(
      subscriptions.map(async (sub) => {
        try {
          await sendNotification(
            {
              endpoint: sub.endpoint,
              expirationTime: sub.expirationTime,
              keys: sub.keys
            },
            payload
          );
          sent += 1;
          deliveredMemberIds.add(sub.uid);
        } catch (err) {
          failed += 1;
          const statusCode =
            typeof err === 'object' && err !== null && 'statusCode' in err
              ? Number((err as { statusCode?: number }).statusCode)
              : 0;
          if (statusCode === 404 || statusCode === 410) {
            await deletePushSubscription(sub.uid, sub.subId);
            removedExpired += 1;
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(msg);
          }
        }
      })
    );

    return NextResponse.json({
      ok: true,
      sent,
      deliveredMembers: deliveredMemberIds.size,
      failed,
      removedExpired,
      totalSubscriptions: subscriptions.length,
      errors: errors.slice(0, 5)
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to send push notification';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
