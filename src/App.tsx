import BcsWorkspace from "./BcsWorkspace";
import EditorApp from "./EditorApp";
import StripsRegistryWorkspace from "./StripsRegistryWorkspace";
import StripsWorkspace from "./StripsWorkspace";
import SummaryApp from "./SummaryApp";
import { ToastViewport } from "./notifications";

type AppMode = "summary" | "template" | "editor" | "strips" | "strips-registry";

const requestedMode = import.meta.env.VITE_BCS_MODE as AppMode | undefined;
const mode: AppMode = requestedMode === "template"
  || requestedMode === "editor"
  || requestedMode === "strips"
  || requestedMode === "strips-registry"
  ? requestedMode
  : "summary";

const titles: Record<AppMode, string> = {
  summary: "Зведення БЧС",
  template: "Шаблон БЧС",
  editor: "Редактор",
  strips: "Редактор позицій по смугах",
  "strips-registry": "Реєстр позицій та екіпажів",
};
document.title = titles[mode];

export default function App() {
  const content = mode === "template" ? <BcsWorkspace variant="template" /> : mode === "editor" ? <EditorApp /> : mode === "strips" ? <StripsWorkspace /> : mode === "strips-registry" ? <StripsRegistryWorkspace /> : <SummaryApp />;
  return <>{content}<ToastViewport /></>;
}
