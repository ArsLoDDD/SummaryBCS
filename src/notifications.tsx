import { isValidElement, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { CheckCircle2, CircleAlert, Info, TriangleAlert } from "lucide-react";
import "./notifications.css";

export type NotificationKind = "success" | "error" | "info" | "warning";
export interface TransientMessage { readonly id: number; readonly kind: NotificationKind; readonly message: string }
const EMPTY: readonly TransientMessage[] = Object.freeze([]);
const DURATIONS: Record<NotificationKind, number> = { success: 5000, error: 8000, info: 5000, warning: 7000 };
const LIMIT = 5;

/** One bounded queue shared by every workspace, independent of page lifetime. */
export function createNotificationStore() {
  let queue = EMPTY; let sequence = 0; let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of [...listeners]) listener(); };
  const schedule = () => {
    if (disposed || timer !== undefined || !queue.length) return;
    timer = setTimeout(() => {
      timer = undefined; queue = Object.freeze(queue.slice(1)); emit(); schedule();
    }, DURATIONS[queue[0].kind]);
  };
  return {
    getSnapshot: () => queue,
    subscribe(listener: () => void) { if (disposed) return () => undefined; listeners.add(listener); return () => { listeners.delete(listener); }; },
    publish(kind: NotificationKind, text: string): boolean {
      if (disposed) return false;
      const message = text.trim().replace(/\r\n?/gu, "\n").slice(0, 4000);
      if (!message || queue.some((item) => item.kind === kind && item.message === message)) return false;
      const item = Object.freeze({ id: ++sequence, kind, message });
      const pending = [...queue];
      if (kind === "error" && pending.length) pending.splice(1, 0, item); else pending.push(item);
      if (pending.length > LIMIT) {
        const candidates = pending.slice(1).filter((entry) => entry !== item);
        const preferred = candidates.filter((entry) => entry.kind !== "error");
        const oldest = (preferred.length ? preferred : candidates).sort((left, right) => left.id - right.id)[0];
        pending.splice(pending.indexOf(oldest), 1);
      }
      queue = Object.freeze(pending); emit(); schedule(); return true;
    },
    /** For an isolated host/test shutdown, never called when a page changes. */
    dispose() { disposed = true; if (timer !== undefined) clearTimeout(timer); timer = undefined; queue = EMPTY; listeners.clear(); },
  };
}

const notifications = createNotificationStore();
export function notifyTransient(kind: NotificationKind, message: string): void { notifications.publish(kind, message); }
/** Keep this hook in the workspace, before an inactive-page early return.
 * A stable event object prevents navigation from replaying an old result;
 * a new event with the same text can report a real retry after expiry.
 */
export function useTransientNotification(kind: NotificationKind | null | undefined, message: string | null | undefined, eventKey?: unknown): void {
  const text = message ?? "";
  useEffect(() => { if (kind && text) notifyTransient(kind, text); }, [kind, text, eventKey]);
}

/** Extract text only: document/error content is never treated as HTML. */
export function notificationText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(notificationText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return notificationText(node.props.children);
  return "";
}

/** Compatibility bridge for existing result state. It occupies no page space. */
export function TransientNotification({ kind, message, children }: { kind: NotificationKind; message?: string; children?: ReactNode }) {
  const text = message ?? notificationText(children);
  useTransientNotification(kind, text);
  return null;
}

/** Mount exactly once at App level; no focus transfer and no dismissal required. */
export function ToastMessage({ notification }: { notification: TransientMessage }) {
  const Icon = notification.kind === "success" ? CheckCircle2 : notification.kind === "error" ? CircleAlert : notification.kind === "warning" ? TriangleAlert : Info;
  return <div className={`app-toast app-toast-${notification.kind}`} role={notification.kind === "error" ? "alert" : "status"} aria-atomic="true">
    <Icon size={20} aria-hidden="true" /><div><p>{notification.message}</p></div>
  </div>;
}
export function ToastViewport() {
  const queue = useSyncExternalStore(notifications.subscribe, notifications.getSnapshot, () => EMPTY);
  const current = queue[0];
  return current ? <aside className="app-toast-viewport" aria-label="Сповіщення програми"><ToastMessage key={current.id} notification={current} /></aside> : null;
}
