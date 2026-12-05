import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactElement } from "react";

type NameRequest = { kind: "name"; title: string; label: string; initial: string; confirm: string; resolve: (value: string | null) => void };
type ConfirmRequest = { kind: "confirm"; title: string; message: string; confirm: string; danger: boolean; resolve: (value: boolean) => void };
type Request = NameRequest | ConfirmRequest;

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';

/** Accessible replacements for window.prompt / window.confirm. */
export function Dialog({ request, finish }: { request: Request; finish: (value: string | boolean | null) => void }) {
  const titleId = useId();
  const [text, setText] = useState(request.kind === "name" ? request.initial : "");
  const root = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (input.current) {
      input.current.focus();
      input.current.select();
    } else root.current?.querySelector<HTMLElement>("button.dialog-confirm")?.focus();
    return () => previous?.focus?.();
  }, []);

  const cancel = () => finish(request.kind === "name" ? null : false);
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      cancel();
    } else if (event.key === "Tab" && root.current) {
      const items = Array.from(root.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (request.kind === "name") {
      const name = text.trim();
      if (name) finish(name);
    } else finish(true);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && cancel()}>
      <section ref={root} className="modal modal--small" role={request.kind === "confirm" ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        <form onSubmit={submit}>
          <header className="modal__header">
            <h2 id={titleId}>{request.title}</h2>
          </header>
          <div className="modal__body">
            {request.kind === "name" ? (
              <label className="import-name">
                {request.label}
                <input ref={input} value={text} onChange={(event) => setText(event.target.value)} required />
              </label>
            ) : (
              <p>{request.message}</p>
            )}
          </div>
          <footer className="modal__footer">
            <button type="button" onClick={cancel}>
              Cancel
            </button>
            <button type="submit" className={`dialog-confirm ${request.kind === "confirm" && request.danger ? "danger" : "primary"}`} disabled={request.kind === "name" && !text.trim()}>
              {request.confirm}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

export function useDialogs() {
  const [request, setRequest] = useState<Request | null>(null);
  const askName = useCallback(
    (title: string, initial: string, confirm = "Save", label = "Name") => new Promise<string | null>((resolve) => setRequest({ kind: "name", title, label, initial, confirm, resolve })),
    [],
  );
  const askConfirm = useCallback(
    (title: string, message: string, confirm = "Confirm", danger = false) => new Promise<boolean>((resolve) => setRequest({ kind: "confirm", title, message, confirm, danger, resolve })),
    [],
  );
  const dialog: ReactElement | null = request ? (
    <Dialog
      key={request.title}
      request={request}
      finish={(value) => {
        (request.resolve as (value: string | boolean | null) => void)(value);
        setRequest(null);
      }}
    />
  ) : null;
  return { askName, askConfirm, dialog, open: request !== null };
}
