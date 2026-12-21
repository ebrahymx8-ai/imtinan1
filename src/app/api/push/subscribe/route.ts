import { NextResponse } from 'next/server';
import {
  deletePushSubscription,
  getSubscriptionDocId,
  savePushSubscriptionToFirestore
} from '@/lib/firestore-rest';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface SubscribeRequestBody {
  uid?: string;
  memberName?: string;
  userAgent?: string;
  subscription?: {
    endpoint?: string;
    expirationTime?: number | null;
    keys?: {
      p256dh?: string;
      auth?: string;
    };
  };
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as SubscribeRequestBody;
    const uid = (body.uid || '').trim();
    const endpoint = (body.subscription?.endpoint || '').trim();
    const p256dh = (body.subscription?.keys?.p256dh || '').trim();
    const auth = (body.subscription?.keys?.auth || '').trim();

    if (!uid) {
      return NextResponse.json(
        { ok: false, error: 'Missing required field: uid' },
        { status: 400 }
      );
    }

    if (!endpoint || !p256dh || !auth) {
      return NextResponse.json(
        { ok: false, error: 'Invalid PushSubscription payload (missing endpoint or keys)' },
        { status: 400 }
      );
    }

    const result = await savePushSubscriptionToFirestore({
      uid,
      memberName: body.memberName,
      endpoint,
      expirationTime: body.subscription?.expirationTime ?? null,
      keys: { p256dh, auth },
      userAgent: body.userAgent || request.headers.get('user-agent') || ''
    });

    return NextResponse.json({
      ok: true,
      subId: result.subId,
      projectId: result.projectId
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save push subscription';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const body = (await request.json()) as { uid?: string; endpoint?: string };
    const uid = (body.uid || '').trim();
    const endpoint = (body.endpoint || '').trim();
    if (!uid || !endpoint) {
      return NextResponse.json(
        { ok: false, error: 'Missing uid or endpoint' },
        { status: 400 }
      );
    }
    const subId = getSubscriptionDocId(endpoint);
    await deletePushSubscription(uid, subId);
    return NextResponse.json({ ok: true, subId });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to delete push subscription';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
