'use client';
import { useLayoutEffect, useRef, useState } from 'react';

const MAX = 4000;

export function Composer({ onSend }: { onSend: (text: string) => void }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const over = text.length > MAX;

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
        <textarea
          id="composer"
          ref={ref}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="message florence"
          className="min-h-[2.75rem] min-w-0 flex-1 resize-none rounded-[1.4rem] border border-line bg-surface px-4 py-2 text-[1rem] leading-snug"
        />
        <button type="submit" className="btn btn-primary" aria-disabled={!text.trim() || over}>
          Send
        </button>
      </div>
    </form>
  );
}
