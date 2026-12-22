import { lazy, Suspense } from "react";
import { isAnonymizerWindow } from "./AnonymizerLauncher";
import BcsWorkspace from "./BcsWorkspace";
import EditorApp from "./EditorApp";
import StripsRegistryWorkspace from "./StripsRegistryWorkspace";
import StripsWorkspace from "./StripsWorkspace";
import SummaryApp from "./SummaryApp";
import WorkspaceCloseGuard from "./WorkspaceCloseGuard";
import { ToastViewport } from "./notifications";

const AnonymizerApp = lazy(() => import("./AnonymizerApp"));
type AppMode = "summary" | "template" | "editor" | "strips" | "strips-registry" | "anonymizer";

const requestedMode = import.meta.env.VITE_BCS_MODE as AppMode | undefined;
const mode: AppMode = requestedMode === "template"
  || requestedMode === "editor"
  || requestedMode === "strips"
  || requestedMode === "strips-registry"
  || requestedMode === "anonymizer"
  ? requestedMode
  : isAnonymizerWindow() ? "anonymizer" : "summary";

const titles: Record<AppMode, string> = {
  summary: "Зведення БЧС",
  anonymizer: "Знеособлення документів",
  template: "Шаблон БЧС",
  editor: "Редактор",
  strips: "Редактор позицій по смугах",
  "strips-registry": "Реєстр позицій та екіпажів",
};
document.title = titles[mode];
if (mode === "editor" || mode === "summary" || mode === "anonymizer") {
  const icon = document.createElement("link");
  icon.rel = "icon";
  icon.href = new URL("../src-tauri/icons/editor/32x32.png", import.meta.url).href;
  document.head.append(icon);
}

export default function App() {
  const content = mode === "anonymizer" ? <>
    <WorkspaceCloseGuard />
    <Suspense fallback={<p role="status">Завантаження…</p>}><AnonymizerApp /></Suspense>
  </> : mode === "template" ? <BcsWorkspace variant="template" /> : mode === "editor" ? <EditorApp />
    : mode === "strips" ? <StripsWorkspace /> : mode === "strips-registry" ? <StripsRegistryWorkspace /> : <SummaryApp />;
  return <>{content}<ToastViewport /></>;
}
