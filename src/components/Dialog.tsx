import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { X } from '../icons';
import ToastRegion from './ToastRegion';

/** Opens a native modal: focus stays inside, and goes back when it closes. */
// eslint-disable-next-line react-refresh/only-export-components
export function useModal(ref: RefObject<HTMLDialogElement | null>) {
  // A layout effect, so whatever opens next takes the focus after it was given back
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const back = document.activeElement as HTMLElement | null;
    const { overflow } = document.body.style;
    if (!el.open) el.showModal();
    el.querySelector<HTMLElement>('[data-first-focus]')?.focus();
    document.body.style.overflow = 'hidden';
    return () => { el.close(); document.body.style.overflow = overflow; back?.focus?.({ preventScroll: true }); };
  }, [ref]);
}

export default function Dialog({ title, note, className = '', bare, onClose, children }: { title: string; note?: string; className?: string; /** The children bring their own scrolling area. */ bare?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useModal(ref);
  return (
    <dialog ref={ref} className={`dialog panel ${className}`} aria-labelledby={id}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dialog-inner">
        <div className="dialog-head">
          <div><h2 id={id}>{title}</h2>{note && <p className="meta m-0">{note}</p>}</div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </div>
        {bare ? children : <div className="dialog-body" tabIndex={0} role="group" aria-labelledby={id}>{children}</div>}
      </div>
      <ToastRegion inDialog />
    </dialog>
  );
}
