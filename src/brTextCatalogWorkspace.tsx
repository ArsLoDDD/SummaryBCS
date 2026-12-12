import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { loadBrLocalCatalog, replaceBrLocalCatalog, saveBrLocalPattern, type BrLocalCatalog, type BrPatternColumn } from "./brLocalCatalog";
import type { ManualTextWorkbook } from "./brTextCatalog";
import { notifyTransient } from "./notifications";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";

type CatalogStatus = "idle" | "loading" | "ready" | "missing" | "error";
interface CatalogState {
  catalog: BrLocalCatalog | null;
  status: CatalogStatus;
  saving: boolean;
  native: boolean;
  load: () => void;
  chooseFile: () => void;
  savePattern?: (id: string, column: BrPatternColumn, original: string, pattern: string) => Promise<void>;
}
const empty: CatalogState = { catalog: null, status: "missing", saving: false, native: false, load() {}, chooseFile() {} };
const BrTextCatalogContext = createContext(empty);
const variant = "br-text-catalog";
const read = () => invoke<string | null>("load_workspace_draft", { variant });
const write = (payload: string) => invoke<void>("save_workspace_draft", { variant, payload });
const explain = (failure: unknown) => typeof failure === "string" ? failure : failure instanceof Error ? failure.message : "Невідома помилка.";

export function useBrTextCatalogState(): CatalogState { return useContext(BrTextCatalogContext); }

/** Picker and settings share one local encrypted catalog and one writer. */
export function BrTextCatalogProvider({ children }: { children: ReactNode }) {
  const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const [catalog, setCatalog] = useState<BrLocalCatalog | null>(null);
  const [status, setStatus] = useState<CatalogStatus>(() => native ? "idle" : "missing");
  const [saving, setSaving] = useState(false);
  const operation = useRef<Promise<void> | null>(null);
  useEffect(() => native ? registerWorkspaceFlush(async () => { await operation.current; }) : undefined, [native]);

  const load = useCallback(() => {
    if (!native || operation.current || status === "ready") return;
    void trackWorkspaceOperation(operation, async () => {
      setStatus("loading");
      try {
        const next = await loadBrLocalCatalog({
          read, write,
          loadDefault: () => invoke<ManualTextWorkbook | null>("manual_document_default_text_cells"),
        });
        setCatalog(next); setStatus(next ? "ready" : "missing");
      } catch (failure: unknown) {
        setStatus("error");
        notifyTransient("error", `Не вдалося відкрити список: ${explain(failure)}`);
      }
    });
  }, [native, status]);

  const chooseFile = useCallback(() => {
    if (!native || operation.current) return;
    void trackWorkspaceOperation(operation, async () => {
      setSaving(true);
      try {
        const path = await open({ title: "Оберіть Excel із готовим текстом", multiple: false, directory: false, filters: [{ name: "Таблиця Excel", extensions: ["xlsx"] }] });
        if (typeof path !== "string" || !path) return;
        const workbook = await invoke<ManualTextWorkbook>("manual_document_text_cells", { path });
        const next = await replaceBrLocalCatalog(workbook, write);
        setCatalog(next); setStatus("ready");
        notifyTransient("success", "Список готових текстів збережено.");
      } catch (failure: unknown) {
        notifyTransient("error", `Не вдалося підключити Excel: ${explain(failure)}`);
      } finally { setSaving(false); }
    });
  }, [native]);

  const savePattern = useCallback(async (id: string, column: BrPatternColumn, original: string, pattern: string) => {
    if (operation.current) throw new Error("Дочекайтеся завершення попередньої операції з довідником.");
    if (!native || status !== "ready" || !catalog) throw new Error("Довідник текстів недоступний.");
    await trackWorkspaceOperation(operation, async () => {
      setSaving(true);
      try {
        const next = await saveBrLocalPattern(catalog, id, column, original, pattern, { read, write });
        setCatalog(next);
      } catch (failure: unknown) {
        throw new Error(explain(failure));
      } finally { setSaving(false); }
    });
  }, [native, status, catalog]);

  return <BrTextCatalogContext.Provider value={{ catalog, status, saving, native, load, chooseFile, savePattern }}>{children}</BrTextCatalogContext.Provider>;
}
