export type BubbleStatus = 'sending' | 'sent' | 'failed';

// A calendar file florence sends shows as a tappable attachment, like iMessage shows a link.
const CAL = /(\/api\/calendar\/[0-9a-f-]{36})/;
function linkify(body: string) {
  return body.split(CAL).map((part, i) =>
    CAL.test(part) ? (
      <a key={i} href={part} download className="font-semibold underline">
        Leo&apos;s appointment.ics
      </a>
    ) : (
      part
    ),
  );
}

export function MessageBubble({
  author,
  body,
  status,
  error,
  onRetry,
  tail = true,
  receipt,
}: {
  author: 'dana' | 'florence';
  body: string;
  status?: BubbleStatus;
  error?: string;
  onRetry?: () => void;
  /** Last bubble in a run from the same sender gets the iMessage tail. */
  tail?: boolean;
  /** "Delivered" under Dana's latest message, like iMessage. */
  receipt?: string;
}) {
  const mine = author === 'dana';
  return (
    <li className={`flex flex-col ${mine ? 'items-end pr-1' : 'items-start pl-1'} ${tail ? 'mb-2' : 'mb-0.5'}`}>
      <span className="sr-only">{mine ? 'you said:' : 'florence said:'}</span>
      <p className={`bubble ${mine ? 'bubble-me' : 'bubble-them'} ${tail ? 'bubble-tail' : ''} ${status === 'sending' ? 'opacity-70' : ''}`}>
        {linkify(body)}
      </p>
      {status === 'sending' && <span className="mt-0.5 px-1 text-[0.75rem] text-muted">Sending…</span>}
      {(status === 'sent' || receipt) && <span className="mt-0.5 px-1 text-[0.75rem] font-medium text-muted">{receipt ?? 'Delivered'}</span>}
      {status === 'failed' && (
        <button type="button" className="mt-0.5 min-h-[2.75rem] px-1 text-[0.8125rem] text-bad" onClick={onRetry}>
          <span aria-hidden="true">⚠︎ </span>
          {error ? `${error}. ` : ''}Not Delivered — tap to retry
        </button>
      )}
    </li>
  );
}
