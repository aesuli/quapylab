import { ReactNode, useEffect, useRef, useState } from "react";

type MenuProps = {
  label: ReactNode;
  ariaLabel?: string;
  align?: "start" | "end";
  className?: string;
  disabled?: boolean;
  children: ReactNode;
};

/**
 * A button that opens a popover list of actions. The popover content stays mounted
 * while closed (just hidden) so file inputs inside it keep working after it closes.
 */
export function Menu({ label, ariaLabel, align = "start", className, disabled, children }: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="menu" ref={root}>
      <button
        type="button"
        className={`menu-trigger${className ? ` ${className}` : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        {label}
      </button>
      <div
        className={`menu-popover menu-popover--${align}`}
        role="menu"
        hidden={!open}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button, label")) setOpen(false);
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function MenuItem({
  children,
  onSelect,
  danger,
  disabled,
}: {
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={`menu-item${danger ? " menu-item--danger" : ""}`}
      disabled={disabled}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}

export function MenuFile({
  children,
  accept,
  disabled,
  onFile,
}: {
  children: ReactNode;
  accept: string;
  disabled?: boolean;
  onFile: (file: File) => void;
}) {
  return (
    <label className={`menu-item${disabled ? " is-disabled" : ""}`} role="menuitem">
      {children}
      <input
        type="file"
        accept={accept}
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onFile(file);
          event.target.value = "";
        }}
      />
    </label>
  );
}

export function MenuHeading({ children }: { children: ReactNode }) {
  return <p className="menu-heading">{children}</p>;
}

export function MenuSeparator() {
  return <hr className="menu-separator" />;
}
