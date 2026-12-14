'use client';
import { useEffect, useId, useRef } from 'react';

export function Sheet({
  open,
  onClose,
  title,
  dashed,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  dashed?: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={`sheet ${dashed ? 'sheet-dashed' : ''}`}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2">
            <h2 id={titleId} className="text-[1.0625rem] font-semibold">
              {title}
            </h2>
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
          </div>
          <div className="overflow-y-auto px-4 py-4">{children}</div>
        </>
      )}
    </dialog>
  );
}
