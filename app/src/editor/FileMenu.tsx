import { useEffect, useRef, useState } from "react";

interface Props {
  canSave: boolean;
  onNew(): void;
  onOpen(): void;
  onOpenExample(): void;
  onOpenGns3(): void;
  onSave(): void;
  onSaveAs(): void;
  onOpenCredentialManager(): void;
}

export function FileMenu({
  canSave,
  onNew,
  onOpen,
  onOpenExample,
  onOpenGns3,
  onSave,
  onSaveAs,
  onOpenCredentialManager,
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function run(fn: () => void) {
    setOpen(false);
    fn();
  }

  return (
    <div className="file-menu" ref={rootRef}>
      <button
        className={`file-menu-button ${open ? "active" : ""}`}
        onClick={() => setOpen((v) => !v)}
      >
        File
      </button>
      {open && (
        <div className="file-menu-popover" role="menu">
          <button onClick={() => run(onNew)}>
            <span>New</span>
            <span className="kbd">Ctrl+N</span>
          </button>
          <button onClick={() => run(onOpen)}>
            <span>Open…</span>
            <span className="kbd">Ctrl+O</span>
          </button>
          <button onClick={() => run(onOpenGns3)}>
            <span>Open from GNS3 server…</span>
          </button>
          <button onClick={() => run(onOpenExample)}>
            <span>Open example topology</span>
          </button>
          <button onClick={() => run(onSave)} disabled={!canSave}>
            <span>Save</span>
            <span className="kbd">Ctrl+S</span>
          </button>
          <button onClick={() => run(onSaveAs)}>
            <span>Save As…</span>
            <span className="kbd">Ctrl+Shift+S</span>
          </button>
          <button onClick={() => run(onOpenCredentialManager)}>
            <span>Manage credentials…</span>
          </button>
        </div>
      )}
    </div>
  );
}
