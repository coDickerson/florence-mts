export function StatusPill({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'bad'; children: React.ReactNode }) {
  const color = { neutral: 'text-muted', ok: 'text-ok', warn: 'text-warn', bad: 'text-bad' }[tone];
  return (
    <span className={`inline-block rounded-full border border-line bg-surface px-3 py-1 text-[0.8125rem] leading-snug ${color}`}>
      {children}
    </span>
  );
}
