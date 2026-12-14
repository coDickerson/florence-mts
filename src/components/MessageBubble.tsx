export type BubbleStatus = 'sending' | 'sent' | 'failed';

export function MessageBubble({
  author,
  body,
  status,
  error,
  onRetry,
}: {
  author: 'dana' | 'florence';
  body: string;
  status?: BubbleStatus;
  error?: string;
  onRetry?: () => void;
}) {
  const mine = author === 'dana';
  return (
    <li className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
      <span className="sr-only">{mine ? 'you said:' : 'florence said:'}</span>
      <p
        className={`max-w-[85%] whitespace-pre-wrap rounded-[1.25rem] px-4 py-2 text-[1rem] leading-relaxed ${
          mine ? 'rounded-br-md bg-dana text-white' : 'rounded-bl-md bg-bubble text-ink'
        }`}
      >
        {body}
      </p>
      {status === 'sending' && <span className="mt-1 px-2 text-[0.8125rem] text-muted">sending…</span>}
      {status === 'sent' && <span className="mt-1 px-2 text-[0.8125rem] text-muted">sent</span>}
      {status === 'failed' && (
        <button type="button" className="btn btn-danger mt-1 text-[0.9375rem]" onClick={onRetry}>
          {error ? `${error}. ` : ''}didn&apos;t send. tap to retry
        </button>
      )}
    </li>
  );
}
