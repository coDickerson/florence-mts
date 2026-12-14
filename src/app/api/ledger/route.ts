import { NextResponse } from 'next/server';
import { route } from '@/server/http';
import { buildLedger } from '@/server/views';

export async function GET(req: Request) {
  return route(req, null, async ({ db, h }) => NextResponse.json({ entries: await buildLedger(db, h) }));
}
