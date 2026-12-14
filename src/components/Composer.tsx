'use client';
import { useLayoutEffect, useRef, useState } from 'react';

const MAX = 4000;

export function Composer({ onSend, onTyping }: { onSend: (text: string) => void; onTyping?: () => void }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const over = text.length > MAX;
  const lastPing = useRef(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [text]);

  function send() {
    const t = text.trim();
    if (!t || over) return;
    onSend(t);
    setText('');
    ref.current?.focus();
  }

  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {over && (
        <p role="alert" className="px-1 text-[0.875rem] text-bad">
          that&apos;s a lot for one message ({text.length} of {MAX} characters). can you split it up?
        </p>
      )}
      <div className="flex items-end gap-2">
        <label htmlFor="composer" className="sr-only">
          message to florence
        </label>
        <div className="flex min-w-0 flex-1 items-end rounded-[1.375rem] border border-line bg-field pl-3.5 focus-within:border-dana focus-within:ring-2 focus-within:ring-dana/40">
          <textarea
            id="composer"
            ref={ref}
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              // tell florence she's mid-thought (throttled), so it waits instead of answering half of it
              if (e.target.value.trim() && Date.now() - lastPing.current > 2000) {
                lastPing.current = Date.now();
                onTyping?.();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) {
                e.preventDefault();
                send();
              }
            }}
            placeholder="iMessage"
            className="min-h-[2.5rem] min-w-0 flex-1 resize-none bg-transparent py-2 text-[1.0625rem] leading-snug outline-none focus-visible:outline-none placeholder:text-muted"
          />
          <button
            type="submit"
            aria-label="Send"
            aria-disabled={!text.trim() || over}
            className="m-[3px] grid h-[2.125rem] w-[2.125rem] shrink-0 place-items-center rounded-full bg-dana text-white aria-disabled:opacity-40 [@media(pointer:coarse)]:h-[2.375rem] [@media(pointer:coarse)]:w-[2.375rem]"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </div>
    </form>
  );
}
