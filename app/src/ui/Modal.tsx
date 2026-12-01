import { useEffect, type ReactNode } from "react";

/** Call `onEscape` when Escape is pressed anywhere while mounted. */
export function useEscapeKey(onEscape: () => void) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onEscape();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onEscape]);
}

/** The shared `.modal-overlay` backdrop: Esc or a click on the backdrop
 *  (not on the dialog inside it) closes. */
export function ModalOverlay({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useEscapeKey(onClose);
  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {children}
    </div>
  );
}

/** Title row of a `.modal` with a Close button on the right. */
export function ModalHeader({ title, onClose }: { title: ReactNode; onClose: () => void }) {
  return (
    <div className="modal-head">
      <h2>{title}</h2>
      <button className="reject" onClick={onClose}>
        Close
      </button>
    </div>
  );
}
