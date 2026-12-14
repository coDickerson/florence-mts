import { NextResponse } from 'next/server';
import { z } from 'zod';
import { simNow } from '@/domain/clock';
import { approveDraft, cancelDraft, editDraft, PolicyError, rejectDraft } from '@/domain/drafts';
import { err, route } from '@/server/http';

const MESSAGES: Record<string, string> = {
  not_found: "i can't find that draft.",
  not_pending: 'that one was already handled.',
  already_sent: 'that already went out.',
  stale_version: "that draft changed since you saw it — here's the latest.",
  hash_mismatch: "that draft changed since you saw it — here's the latest.",
  expired: "that draft expired, so i didn't send it. ask me if you still want it.",
};
const Approve = z.object({ version: z.number().int().positive(), bodyHash: z.string().length(64) }).strict();
const Edit = z.object({ version: z.number().int().positive(), body: z.string().trim().min(1).max(3000) }).strict();
const Empty = z.object({}).strict();
const Id = z.string().uuid();

export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await ctx.params;
  if (!Id.safeParse(id).success) return err(404, 'not_found', MESSAGES.not_found);
  const schema = action === 'approve' ? Approve : action === 'edit' ? Edit : action === 'reject' || action === 'cancel' ? Empty : null;
  if (!schema) return err(404, 'not_found', 'unknown action');
  return route(req, schema as z.ZodType<Record<string, unknown>>, async ({ db, h, input }) => {
    const now = await simNow(db, h);
    if (action === 'approve') {
      const r = await approveDraft(db, h, { draftId: id, version: input.version as number, bodyHash: input.bodyHash as string, via: 'button', now });
      return NextResponse.json(r.ok ? { ok: true } : { ok: false, reason: r.reason, message: MESSAGES[r.reason] });
    }
    if (action === 'cancel') {
      // Undo: only possible while it's still held in the outbox.
      const r = await cancelDraft(db, h, id, now);
      return NextResponse.json(
        r.ok ? { ok: true } : { ok: false, reason: r.reason, message: r.alreadySent ? 'too late, that already went out.' : MESSAGES[r.reason] },
      );
    }
    if (action === 'reject') {
      const r = await rejectDraft(db, h, id, now);
      return NextResponse.json(r.ok ? { ok: true } : { ok: false, reason: r.reason, message: MESSAGES[r.reason] });
    }
    try {
      await editDraft(db, h, id, input.body as string, input.version as number, now);
      return NextResponse.json({ ok: true });
    } catch (e) {
      if (e instanceof PolicyError) return NextResponse.json({ ok: false, reason: e.code, message: MESSAGES[e.code] ?? 'that can’t be edited now.' });
      throw e;
    }
  });
}
