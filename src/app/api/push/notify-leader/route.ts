import { NextResponse } from 'next/server';
import {
  deletePushSubscription,
  listUserPushSubscriptions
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

interface NotifyLeaderBody {
  event?: 'new_member' | 'habit_completed';
  memberName?: string;
  habitName?: string;
  details?: string;
  title?: string;
  body?: string;
}

export async function POST(request: Request) {
  try {
    const reqBody = (await request.json()) as NotifyLeaderBody;

    const vapidPublicKey = cleanEnv(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY);
    const vapidPrivateKey = cleanEnv(process.env.VAPID_PRIVATE_KEY);
    const vapidSubject = cleanEnv(process.env.VAPID_SUBJECT) || 'mailto:admin@imtinan.app';

    if (!vapidPublicKey || !vapidPrivateKey) {
      return NextResponse.json(
        {
          ok: false,
          error: 'VAPID keys are not configured.'
        },
        { status: 500 }
      );
    }

    const subscriptions = await listUserPushSubscriptions('leader');
    if (subscriptions.length === 0) {
      return NextResponse.json({
        ok: true,
        sent: 0,
        failed: 0,
        removedExpired: 0,
        totalSubscriptions: 0,
        message: 'لا يوجد جهاز ليدر مفعّل للإشعارات بعد.'
      });
    }

    const memberName = (reqBody.memberName || 'مشترك').trim();
    const habitName = (reqBody.habitName || '').trim();
    const details = (reqBody.details || '').trim();

    let title = (reqBody.title || '').trim();
    let body = (reqBody.body || '').trim();

    if (!title || !body) {
      if (reqBody.event === 'new_member') {
        title = title || '🌸 مشترك جديد في امتنان';
        body = body || `انضم مشترك جديد إلى امتنان: ${memberName} ✨`;
      } else {
        title = title || '🎉 إنجاز جديد في امتنان';
        body =
          body ||
          `أتمّ ${memberName} مهمة "${habitName || 'عادة يومية'}"${details ? ` (${details})` : ''} ✓`;
      }
    }

    const { setVapidDetails, sendNotification } = await import('web-push');
    setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

    const payload = JSON.stringify({
      title,
      body,
      url: '/leader',
      target: 'leader',
      icon: '/assets/icon-192.png',
      badge: '/assets/icon-192.png',
      tag: `imtinan-leader-${Date.now()}`
    });

    let sent = 0;
    let failed = 0;
    let removedExpired = 0;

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
        } catch (err) {
          failed += 1;
          const statusCode =
            typeof err === 'object' && err !== null && 'statusCode' in err
              ? Number((err as { statusCode?: number }).statusCode)
              : 0;
          if (statusCode === 404 || statusCode === 410) {
            await deletePushSubscription('leader', sub.subId);
            removedExpired += 1;
          }
        }
      })
    );

    return NextResponse.json({
      ok: true,
      sent,
      failed,
      removedExpired,
      totalSubscriptions: subscriptions.length
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to notify leader';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
