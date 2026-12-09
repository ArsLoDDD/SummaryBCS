import { useState } from "react";
import BcsWorkspace from "./BcsWorkspace";
import SharedCrewRegister from "./SharedCrewRegister";
import PbdWorkspace from "./PbdWorkspace";
import type { SharedEditorBridge } from "./editorShared";

export default function EditorApp() {
  const [tab, setTab] = useState<"bcs" | "crew-register" | "pbd" | "data">("bcs");
  const [source, setSource] = useState<SharedEditorBridge | null>(null);
  return (
    <div className="editor-document-shell">
      <nav className="document-tabs" role="tablist" aria-label="Таблиця редактора">
        <button role="tab" aria-selected={tab === "bcs"} onClick={() => setTab("bcs")}>БЧС</button>
        <button role="tab" aria-selected={tab === "crew-register"} onClick={() => setTab("crew-register")}>План польотів</button>
        <button role="tab" aria-selected={tab === "pbd"} onClick={() => setTab("pbd")}>ПБД</button>
        <button role="tab" aria-selected={tab === "data"} onClick={() => setTab("data")}>Дані</button>
      </nav>
      <div className="editor-document-body" role="tabpanel" hidden={tab !== "bcs" && tab !== "data"}>
        <BcsWorkspace variant="editor" view={tab === "data" ? "data" : "bcs"} onSharedState={setSource} />
      </div>
      <div className="editor-document-body" role="tabpanel" hidden={tab !== "crew-register"}>
        <SharedCrewRegister source={source} onOpenData={() => setTab("data")} />
      </div>
      <div className="editor-document-body" role="tabpanel" hidden={tab !== "pbd"}>
        <PbdWorkspace source={source} active={tab === "pbd"} onOpenData={() => setTab("data")} />
      </div>
    </div>
  );
}
