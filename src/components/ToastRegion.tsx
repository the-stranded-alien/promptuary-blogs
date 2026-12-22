import { X } from '../icons';
import { dismiss, useToast } from '../lib/toast';

/** Dialogs have their own, because nothing outside an open dialog can be clicked. */
export default function ToastRegion({ inDialog }: { inDialog?: boolean }) {
  const t = useToast();
  return (
    <div className={`toast-region ${inDialog ? 'in-dialog' : ''}`} role="status">
      {t && (
        <div className="toast" key={t.id}>
          <span>{t.text}</span>
          {t.action && <button type="button" onClick={() => { const { run } = t.action!; dismiss(); run(); }}>{t.action.label}</button>}
          {(t.stays || !t.action) && <button type="button" aria-label="Dismiss" onClick={dismiss}><X size={14} variant="outline" /></button>}
        </div>
      )}
    </div>
  );
}
