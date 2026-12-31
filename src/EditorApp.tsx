import EditorArchiveControl from "./EditorArchiveControl";
import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import WorkspaceCloseGuard from "./WorkspaceCloseGuard";
import { LoaderCircle } from "lucide-react";
import BcsWorkspace from "./BcsWorkspace";
import SharedCrewRegister from "./SharedCrewRegister";
import PbdWorkspace from "./PbdWorkspace";
import PaymentsWorkspace from "./PaymentsWorkspace";
import BrWorkspace from "./BrWorkspace";
import { BrTextCatalogProvider } from "./brTextCatalogWorkspace";
import type { BcsDataTab } from "./BcsDataPanel";
import type { SharedEditorBridge } from "./editorShared";
import type { PbdWorkspaceState } from "./pbdModel";
import EditorDataTransferControls from "./EditorDataTransferControls";
import type { EditorTransferMode } from "./editorDataTransfer";
import { captureWorkspaceSaves, flushWorkspaceSaves } from "./workspaceClose";
import "./documentWorkspace.css";

export default function EditorApp() {
  const [tab, setTab] = useState<"bcs" | "crew-register" | "br" | "pbd" | "jbd" | "payments" | "data">("bcs");
  const [journalReference, setJournalReference] = useState<{ brId?: string; pbdDate?: string }>();
  const [reportLink, setReportLink] = useState<string | null>(null);
  const clearReportLink = useCallback(() => setReportLink(null), []);
  function openJournal(reference?: { brId?: string; pbdDate?: string }) {
    if (tab === "jbd") return;
    setJournalReference(reference); setTab("jbd");
  }
  const [dataTab, setDataTab] = useState<BcsDataTab>("people");
  function openSettings() { setDataTab("settings"); setTab("data"); }
  const [source, setSource] = useState<SharedEditorBridge | null>(null);
  const [pbdSource, setPbdSource] = useState<PbdWorkspaceState | null>(null);
  const [transfer, setTransfer] = useState<EditorTransferMode | null>(null);
  const [workspacesMounted, setWorkspacesMounted] = useState(true);
  const [epoch, setEpoch] = useState(0);
  const [transferProtectionReady, setTransferProtectionReady] = useState(() => typeof window === "undefined" || !("__TAURI_INTERNALS__" in window));
  const transferRef = useRef<EditorTransferMode | null>(null);
  const detachedRef = useRef(false);
  const afterTransfer = useCallback((mode: EditorTransferMode, changed: boolean) => {
    if (detachedRef.current) {
      flushSync(() => {
        if (changed) {
          setJournalReference(undefined);
          setReportLink(null);
          if (mode === "reset") { setDataTab("people"); setTab("bcs"); }
        }
        setSource(null);
        setPbdSource(null);
        setEpoch((value) => value + 1);
        setWorkspacesMounted(true);
        setTransfer(null);
      });
      detachedRef.current = false;
    } else flushSync(() => setTransfer(null));
    transferRef.current = null;
  }, []);
  const beforeTransfer = useCallback(async (mode: EditorTransferMode) => {
    if (transferRef.current) throw new Error("Операція з даними вже виконується.");
    transferRef.current = mode;
    flushSync(() => setTransfer(mode));
    try {
      // First preserve user edits without unmounting on a normal save failure.
      await flushWorkspaceSaves();
      const drain = captureWorkspaceSaves();
      detachedRef.current = true;
      flushSync(() => { setWorkspacesMounted(false); setSource(null); setPbdSource(null); });
      // Detachment stops new read/effect publications; the captured closures
      // finish any saves that arrived while the first flush was running.
      await drain();
    } catch (failure) {
      afterTransfer(mode, false);
      throw failure;
    }
  }, [afterTransfer]);
  return (
    <div className="editor-document-shell">
      <WorkspaceCloseGuard transfer={transferRef} onReady={setTransferProtectionReady} />
      <nav className="document-tabs" role="tablist" aria-label="Розділи редактора" {...(transfer ? { inert: "" } : {})}>
        <button role="tab" aria-selected={tab === "bcs"} onClick={() => setTab("bcs")}>БЧС</button>
        <button role="tab" aria-selected={tab === "crew-register"} onClick={() => setTab("crew-register")}>План польотів</button>
        <button role="tab" aria-selected={tab === "br"} onClick={() => setTab("br")}>БР</button>
        <button role="tab" aria-selected={tab === "pbd"} onClick={() => setTab("pbd")}>ПБД</button>
        <button role="tab" aria-selected={tab === "jbd"} onClick={() => openJournal()}>ЖБД</button>
        <button role="tab" aria-selected={tab === "payments"} onClick={() => setTab("payments")}>Виплати</button>
        <button role="tab" aria-selected={tab === "data"} onClick={() => setTab("data")}>Дані</button>
        <EditorArchiveControl />
      </nav>
      <header className="editor-data-transfer-header" hidden={tab !== "data"}>
        <h2>Дані</h2>
        <div className="editor-data-transfer-actions">
          <EditorDataTransferControls disabled={!source?.ready || Boolean(source?.busy) || Boolean(transfer) || !transferProtectionReady}
            battalionData={source?.data.blocks.some((block) => block.battalionUnit) ? source.data : undefined}
            showReset={tab === "data" && dataTab === "settings"} unitName={source?.unitName}
            beforeTransfer={beforeTransfer} afterTransfer={afterTransfer} />
        </div>
      </header>
      {workspacesMounted && <BrTextCatalogProvider key={epoch}><div className="editor-workspaces" {...(transfer ? { inert: "" } : {})}>
      <div className="editor-document-body" role="tabpanel" hidden={tab !== "bcs" && tab !== "data"}>
        <BcsWorkspace variant="editor" active={tab === "bcs" || tab === "data"} view={tab === "data" ? "data" : "bcs"} dataTab={dataTab} onDataTabChange={setDataTab} onSharedState={setSource} externalBusy={Boolean(transfer)} />
      </div>
      <div className="editor-document-body" role="tabpanel" hidden={tab !== "crew-register"}>
        <SharedCrewRegister source={source} active={tab === "crew-register"} onOpenData={() => setTab("data")} />
      </div>
      <div className="editor-document-body" role="tabpanel" hidden={tab !== "pbd"}>
        <PbdWorkspace source={source} onOpenImported={transfer ? undefined : () => setTab("pbd")} onOpenSignerSettings={openSettings} active={tab === "pbd"} onOpenData={() => setTab("data")} onSharedState={setPbdSource}
          linkedDate={reportLink} onLinkHandled={clearReportLink} onCreateJournalEntry={(pbdDate) => openJournal({ pbdDate })} />
      </div>
      <div className="editor-document-body" role="tabpanel" hidden={tab !== "br" && tab !== "jbd"}>
        <BrWorkspace archiveReports={pbdSource} source={source} active={tab === "br"} onCreateJournalEntry={(brId) => openJournal({ brId })}
          journal={tab === "jbd" ? { initialReference: journalReference, reports: pbdSource,
            onOpenBr: () => setTab("br"), onOpenPbd: (date) => { setReportLink(date); setTab("pbd"); } } : undefined}
          onOpenCatalogSettings={openSettings} onOpenSignerSettings={openSettings} />
      </div>
      <div className="editor-document-body" role="tabpanel" hidden={tab !== "payments"}>
        <PaymentsWorkspace source={source} pbdSource={pbdSource} active={tab === "payments"} onOpenData={() => setTab("data")} />
      </div>
      </div></BrTextCatalogProvider>}
      {transfer && <div className="bcs-working-overlay" role="status"><LoaderCircle className="spin" size={24} /><span>{transfer === "reset" ? "Скидання даних…" : transfer === "import" ? "Імпорт даних…" : "Експорт даних…"}</span></div>}
    </div>
  );
}
