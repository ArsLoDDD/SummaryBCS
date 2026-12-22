import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { validCrewDate } from "./crewRegister";
import { useTransientNotification } from "./notifications";
import { validPaymentMonth } from "./paymentsModel";
import { newSummaryPay } from "./summaryPayModel";
import { stagePayBatch, type PayImportItem } from "./summaryPayImport";
import { restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import type { SummaryPayState } from "./summaryPayTypes";
import { registerWorkspaceFlush } from "./workspaceClose";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";

const variant = "payments-summary";
const byteLimit = 20 * 1024 * 1024; // Same UTF-8 limit as draft.rs.

interface Snapshot {
  state: SummaryPayState;
  loaded: boolean;
  native: boolean;
  status: "loading" | "saving" | "saved" | "failed";
  error: string;
}
interface Pending { payload: string; operation?: Promise<void> }

function checkedPayload(state: SummaryPayState) {
  if (!validPaymentMonth(state.month)) throw new Error("Перевірте місяць обліку.");
  if (state.defaultStart !== "" && !validCrewDate(state.defaultStart)) throw new Error("Перевірте дату початку обліку.");
  const payload = serializeSummaryPay(state);
  // A UTF-16 unit occupies at most three UTF-8 bytes. Small drafts need no
  // additional buffer on each cell edit.
  if (payload.length > byteLimit || (payload.length * 3 > byteLimit && new TextEncoder().encode(payload).length > byteLimit)) {
    throw new Error("Чернетка виплат перевищить 20 МБ. Попередні дані збережено без змін.");
  }
  return payload;
}

/** Keep the committed view and the exact bytes accepted for saving together.
 * A close request can arrive before React has rendered the latest import. */
export function createSummaryPayDraft(native: boolean) {
  let snapshot: Snapshot = { state: newSummaryPay(), loaded: !native, native, status: native ? "loading" : "saved", error: "" };
  const listeners = new Set<() => void>();
  const queue = new WorkspaceSaveQueue((payload) => invoke<void>("save_workspace_draft", { variant, payload }));
  let reading: Promise<void> | undefined;
  let pending: Pending | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function publish(patch: Partial<Snapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }

  function failed(action: string, error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    publish({ status: "failed", error: action + " " + detail });
  }

  function load(retry = false) {
    if (snapshot.loaded || reading || (snapshot.status === "failed" && !retry)) return reading;
    publish({ status: "loading", error: "" });
    reading = invoke<string | null>("load_workspace_draft", { variant }).then((raw) => {
      if (raw === null && retry) throw new Error("Раніше збережену чернетку не знайдено.");
      let state = newSummaryPay();
      if (raw !== null) {
        let parsed: unknown;
        try { parsed = JSON.parse(raw); } catch { throw new Error("Чернетка містить пошкоджений JSON."); }
        state = restoreSummaryPay(parsed);
      }
      publish({ state, loaded: true, status: "saved" });
    }).catch((err: unknown) => {
      failed("Не вдалося відкрити облік виплат. Запис заблоковано.", err);
    }).finally(() => { reading = undefined; });
    return reading;
  }

  async function flush(): Promise<void> {
    while (pending) {
      clearTimeout(timer);
      const entry = pending;
      const operation = entry.operation ??= queue.enqueue(entry.payload);
      try {
        await operation;
      } catch (error) {
        // A later full snapshot includes all retained edits and supersedes this one.
        if (entry !== pending) continue;
        if (entry.operation === operation) {
          entry.operation = undefined;
          failed("Не вдалося зберегти облік виплат.", error);
        }
        throw error;
      }
      if (entry === pending) {
        pending = undefined;
        publish({ status: "saved", error: "" });
      }
    }
  }

  function update(state: SummaryPayState) {
    if (!snapshot.loaded) throw new Error("Спочатку відкрийте чернетку виплат.");
    const payload = checkedPayload(state);
    // Only the import path needs to re-read the full dictionary. A cell edit
    // reuses the already validated array of sources.
    if (state.files !== snapshot.state.files || state.review !== snapshot.state.review) restoreSummaryPay(JSON.parse(payload));
    if (!native) { publish({ state }); return; }
    pending = { payload };
    clearTimeout(timer);
    timer = setTimeout(() => { void flush().catch(() => {}); }, 350);
    publish({ state, status: "saving", error: "" });
  }

  async function storeAnalysis(items: PayImportItem[]) {
    const result = stagePayBatch(snapshot.state, items);
    if (result.next !== snapshot.state) update(result.next);
    await flush();
    return result;
  }

  function retry() {
    if (!snapshot.loaded) { void load(true); return; }
    if (pending) {
      publish({ status: "saving", error: "" });
      void flush().catch(() => {});
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    load, update, retry, flush, storeAnalysis,
  };
}

export function useSummaryPayDraft(active: boolean) {
  const [draft] = useState(() => createSummaryPayDraft(typeof window !== "undefined" && "__TAURI_INTERNALS__" in window));
  const snapshot = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  useEffect(() => { if (active) void draft.load(); }, [active, draft]);
  useEffect(() => registerWorkspaceFlush(draft.flush), [draft]);
  useTransientNotification("error", snapshot.error);
  return { ...snapshot, update: draft.update, retry: draft.retry, flush: draft.flush, storeAnalysis: draft.storeAnalysis };
}
