import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { households } from '@/db/schema';
import { route } from '@/server/http';

const TYPING_TTL_MS = 4_000;

/** Dana is composing: florence holds her reply until she's done (see waitForQuiet). */
export async function POST(req: Request) {
  return route(req, null, async ({ db, h }) => {
    await db.update(households).set({ typingUntil: new Date(Date.now() + TYPING_TTL_MS) }).where(eq(households.id, h));
    return new NextResponse(null, { status: 204 });
  });
}
