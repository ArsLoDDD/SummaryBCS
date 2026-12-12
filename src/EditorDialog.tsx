import { useEffect, useId, useRef, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import "./bcsData.css";

export function EditorDialog({ title, children, secondaryActions, onClose, onSubmit, submitLabel = "Зберегти", submitDisabled = false, destructive = false, showCancel = true, showSubmit = true, closeOnBackdrop = true, className = "" }: {
  title: string; children: ReactNode; secondaryActions?: ReactNode; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  submitLabel?: string; submitDisabled?: boolean; destructive?: boolean; showCancel?: boolean; showSubmit?: boolean; closeOnBackdrop?: boolean; className?: string;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLFormElement>(null);
  const outsideDown = useRef<number | null>(null);
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const form = dialogRef.current;
    const first = form?.querySelector<HTMLElement>("input:not(:disabled), textarea:not(:disabled), .custom-select-trigger:not(:disabled)");
    (first ?? form?.querySelector<HTMLElement>(destructive ? ".bcs-data-modal-actions button[type=button]" : ".bcs-data-modal-content button:not(:disabled)") ?? form)?.focus();
    return () => { if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true }); };
  }, [destructive]);
  useEffect(() => {
    function dismissByKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat) return;
      const modals = document.querySelectorAll(".bcs-data-modal[aria-modal=true]");
      if (modals[modals.length - 1] !== dialogRef.current) return;
      event.preventDefault();
      onClose();
    }
    document.addEventListener("keydown", dismissByKey);
    return () => document.removeEventListener("keydown", dismissByKey);
  }, [onClose]);
  return createPortal(<div className="bcs-data-modal-backdrop"
    onPointerDown={(event) => { outsideDown.current = event.button === 0 && event.target === event.currentTarget ? event.pointerId : null; }}
    onPointerCancel={() => { outsideDown.current = null; }}
    onPointerUp={(event) => {
      const dismiss = closeOnBackdrop && event.pointerId === outsideDown.current && event.target === event.currentTarget
        && document.elementFromPoint(event.clientX, event.clientY) === event.currentTarget;
      outsideDown.current = null;
      if (dismiss) onClose();
    }}>
    <form ref={dialogRef} className={`bcs-data-modal ${className}`.trim()} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onSubmit={onSubmit}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
        const elements = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]') ?? []).filter((element) => element.getClientRects().length > 0);
        const first = elements[0]; const last = elements[elements.length - 1];
        if (document.activeElement === dialogRef.current) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
        else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      <div className="bcs-data-modal-heading"><h3 id={titleId}>{title}</h3><button type="button" className="bcs-data-icon-button" onClick={onClose} aria-label="Закрити"><X size={20} /></button></div>
      <div className="bcs-data-modal-content">{children}</div>
      {(showCancel || showSubmit) && <div className="bcs-data-modal-actions">
        {secondaryActions}
        {showCancel && <button type="button" className="bcs-data-button" onClick={onClose}>Скасувати</button>}
        {showSubmit && <button type="submit" disabled={submitDisabled} className={`bcs-data-button ${destructive ? "bcs-data-button-danger" : "bcs-data-button-primary"}`}>{submitLabel}</button>}
      </div>}
    </form>
  </div>, document.body);
}
