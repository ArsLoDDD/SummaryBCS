import { useEffect, useId, useRef, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import "./bcsData.css";

export function EditorDialog({ title, children, onClose, onSubmit, submitLabel = "Зберегти", destructive = false, showCancel = true, className = "" }: {
  title: string; children: ReactNode; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  submitLabel?: string; destructive?: boolean; showCancel?: boolean; className?: string;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLFormElement>(null);
  const outsideDown = useRef(false);
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const first = dialogRef.current?.querySelector<HTMLElement>("input, textarea, .custom-select-trigger");
    (first ?? dialogRef.current?.querySelector<HTMLButtonElement>('button[type="submit"]'))?.focus();
    return () => previousFocus?.focus();
  }, []);
  return createPortal(<div className="bcs-data-modal-backdrop"
    onMouseDown={(event) => { outsideDown.current = event.target === event.currentTarget; }}
    onMouseUp={(event) => { const dismiss = outsideDown.current && event.target === event.currentTarget; outsideDown.current = false; if (dismiss) onClose(); }}>
    <form ref={dialogRef} className={`bcs-data-modal ${className}`.trim()} role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={onSubmit}
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); onClose(); }
        if (event.key !== "Tab") return;
        const elements = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]') ?? []);
        const first = elements[0]; const last = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      <div className="bcs-data-modal-heading"><h3 id={titleId}>{title}</h3><button type="button" className="bcs-data-icon-button" onClick={onClose} aria-label="Закрити"><X size={20} /></button></div>
      <div className="bcs-data-modal-content">{children}</div>
      <div className="bcs-data-modal-actions">
        {showCancel && <button type="button" className="bcs-data-button" onClick={onClose}>Скасувати</button>}
        <button type="submit" className={`bcs-data-button ${destructive ? "bcs-data-button-danger" : "bcs-data-button-primary"}`}>{submitLabel}</button>
      </div>
    </form>
  </div>, document.body);
}
