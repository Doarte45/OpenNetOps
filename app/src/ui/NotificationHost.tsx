// Renders the toasts and the confirm dialog from ./notify, and the app update
// notice. Mount once.
import { useEffect, useRef } from "react";
import { DIALOG_ATTR, dismissToast, useNotifications, type PendingConfirm } from "./notify";
import { IconClose } from "./icons";
import { UpdateNotice } from "../updates/UpdateNotice";
import "./notify.css";

export function NotificationHost() {
  const toasts = useNotifications((s) => s.toasts);
  const current = useNotifications((s) => s.confirms[0]);
  return (
    <>
      {current && <ConfirmDialog key={current.id} dialog={current} />}
      <div className="toast-stack" role="region" aria-label="Notifications">
        <UpdateNotice />
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.variant}`} role={t.variant === "error" ? "alert" : "status"}>
            <span className="toast-message">{t.message}</span>
            <button className="toast-close" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
              <IconClose size={12} />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

function ConfirmDialog({ dialog }: { dialog: PendingConfirm }) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => confirmRef.current?.focus(), []);
  const titleId = `confirm-title-${dialog.id}`;
  const messageId = `confirm-message-${dialog.id}`;
  return (
    <div className="modal-overlay confirm-overlay">
      <div
        className="modal confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={dialog.message ? messageId : undefined}
        {...{ [DIALOG_ATTR]: "" }}
      >
        <h2 id={titleId}>{dialog.title}</h2>
        {dialog.message && (
          <p id={messageId} className="confirm-message">
            {dialog.message}
          </p>
        )}
        <div className="actions">
          <button className="btn" data-role="cancel" onClick={() => dialog.resolve(false)}>
            {dialog.cancelLabel ?? "Cancel"}
          </button>
          <button
            ref={confirmRef}
            className={`btn ${dialog.danger ? "danger" : "primary"}`}
            onClick={() => dialog.resolve(true)}
          >
            {dialog.confirmLabel ?? "OK"}
          </button>
        </div>
      </div>
    </div>
  );
}
