import { useEffect, useRef, type ReactNode } from "react";

type ModalProps = {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  /**
   * Optional replacement for the header's <h2>, for dialogs whose title gains
   * extra header controls (the connect kit's inline rename). `title` still
   * drives the dialog's aria-label either way.
   */
  titleSlot?: ReactNode;
};

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({ title, onClose, children, wide, titleSlot }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  /** element that had focus before the dialog opened, restored on close */
  const restoreRef = useRef<HTMLElement | null>(null);
  const capturedRef = useRef(false);

  /**
   * Capture the opener during RENDER, not in an effect. A field carrying
   * autoFocus takes focus the moment it is inserted, which happens before
   * effects run, so an effect would capture the dialog's own input and then
   * "restore" focus to a node that no longer exists.
   */
  if (!capturedRef.current) {
    capturedRef.current = true;
    const active = document.activeElement;
    restoreRef.current = active instanceof HTMLElement ? active : null;
  }

  useEffect(() => {
    // Only take focus when nothing inside the dialog claimed it already, so a
    // field's autoFocus still wins.
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus();
    return () => {
      const opener = restoreRef.current;
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      // Keep tabbing inside the dialog: without this, Tab walks into the page
      // behind the backdrop, which reads as a broken dialog.
      const dialog = dialogRef.current;
      if (!dialog) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const inDialog = dialog.contains(document.activeElement);
      if (!e.shiftKey && (document.activeElement === last || !inDialog)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && (document.activeElement === first || !inDialog)) {
        e.preventDefault();
        last.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        className={`modal ${wide ? "modal-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <div className="modal-header">
          {titleSlot ?? <h2>{title}</h2>}
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
