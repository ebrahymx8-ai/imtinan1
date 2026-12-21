import { NextResponse } from 'next/server';
import { verifyLeaderPin } from '@/lib/firebase';
import { deleteMemberCompletely } from '@/lib/firestore-rest';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface DeleteMemberRequestBody {
  pin?: string;
  uid?: string;
  memberName?: string;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as DeleteMemberRequestBody;
    if (!body.pin || !verifyLeaderPin(body.pin)) {
      return NextResponse.json(
        { ok: false, error: 'الرمز السري (PIN) غير صحيح أو مفقود.' },
        { status: 401 }
      );
    }

    const uid = (body.uid || '').trim();
    if (!uid) {
      return NextResponse.json(
        { ok: false, error: 'معرّف المشترك (uid) مطلوب.' },
        { status: 400 }
      );
    }

    const result = await deleteMemberCompletely(uid, body.memberName);
    return NextResponse.json({
      ok: true,
      uid,
      ...result
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'تعذّر حذف المشترك من Firestore.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
