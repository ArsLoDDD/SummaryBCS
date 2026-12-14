import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LoaderCircle } from "lucide-react";
import { notifyTransient } from "./notifications";
import { captureWorkspaceSaves, createCloseController, type CloseState } from "./workspaceClose";
import type { EditorTransferMode } from "./editorDataTransfer";
import "./WorkspaceCloseGuard.css";

interface Props {
  transfer?: { readonly current: EditorTransferMode | null };
  onReady?: (ready: boolean) => void;
}

/** Exactly one guard per native window, mounted outside any replaceable editor. */
export default function WorkspaceCloseGuard({ transfer, onReady }: Props) {
  const [state, setState] = useState<CloseState>(null);
  const controller = useRef<ReturnType<typeof createCloseController> | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    const appWindow = getCurrentWindow();
    const guard = createCloseController(async () => {
      if (transfer?.current) throw new Error("Триває операція з даними. Дочекайтеся завершення, щоб не перервати запис файлів.");
      await captureWorkspaceSaves()();
    }, () => appWindow.destroy(), (next) => {
      // Enter the modal and commit the focused control's blur handler before
      // taking the final snapshot. This also prevents edits during the flush.
      flushSync(() => setState(next));
    }, () => invoke<void>("acknowledge_window_close"));
    controller.current = guard;
    let unlisten: (() => void) | undefined;
    void appWindow.onCloseRequested(guard.request).then((stop) => {
      if (controller.current !== guard) { stop(); return; }
      unlisten = stop;
      onReady?.(true);
    }).catch(() => {
      if (controller.current === guard) notifyTransient("error", "Не вдалося ввімкнути перевірку збереження перед закриттям. Перезапустіть програму.");
    });
    return () => { guard.dispose(); controller.current = null; unlisten?.(); };
  }, [transfer, onReady]);

  const open = !!state;
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!open || !modal) return;
    if (typeof modal.showModal === "function") modal.showModal();
    else modal.setAttribute("open", "");
    return () => modal.close?.();
  }, [open]);

  if (!state) return null;
  const cancel = () => controller.current?.cancel();
  const failed = state.phase === "failed";
  return createPortal(<dialog className="workspace-close-dialog" ref={dialog} aria-labelledby="workspace-close-title"
    aria-modal="true" onCancel={(event) => { event.preventDefault(); cancel(); }}
    onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}>
    {failed ? <>
      <h2 id="workspace-close-title">{state.step === "saving" ? "Збереження не підтверджено" : "Вікно не закрилося"}</h2>
      <p role="alert">{state.detail}</p>
      {state.step === "saving" && <p>Якщо закрити вікно зараз, останні зміни можуть втратитися.</p>}
    </> : <h2 id="workspace-close-title" role="status"><LoaderCircle className="spin" size={18} />
      {state.phase === "saving" ? "Зберігаю зміни…" : "Закриваю вікно…"}</h2>}
    <div className="workspace-close-actions">
      <button type="button" className="bcs-data-button" disabled={state.phase === "closing"} onClick={cancel}>Скасувати</button>
      {failed && state.step === "saving" && <button type="button" className="bcs-data-button workspace-close-discard"
        onClick={() => controller.current?.discard()}>Закрити без збереження</button>}
      {failed && <button type="button" className="bcs-data-button bcs-data-button-primary"
        onClick={() => controller.current?.retry()}>Повторити</button>}
    </div>
  </dialog>, document.body);
}
