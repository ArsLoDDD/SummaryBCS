import { useEffect, useState, useSyncExternalStore } from "react";
import { FolderOpen, LoaderCircle } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { archiveState, flushArchive, openArchiveFolder, subscribeArchive } from "./editorArchive";
import { journalDate } from "./documentDate";
import { registerWorkspaceFlush } from "./workspaceClose";
import { notifyTransient } from "./notifications";

export default function EditorArchiveControl() {
  const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const [path, setPath] = useState("");
  const [problem, setProblem] = useState(false);
  const status = useSyncExternalStore(subscribeArchive, archiveState, archiveState);
  useEffect(() => {
    if (!native) return;
    let previous = "";
    let stopped = false;
    function prepare() {
      const date = journalDate();
      if (date === previous) return;
      previous = date;
      void invoke<{ path: string; fallback: boolean }>("editor_archive_init", { date }).then((location) => {
        if (stopped) return;
        setProblem(false);
        setPath(location.path);
        if (location.fallback) notifyTransient("warning", "Папка програми недоступна для запису. Архів розміщено в «Документах». " + location.path);
      }).catch((error: unknown) => {
        if (stopped) return;
        setProblem(true);
        notifyTransient("error", String(error));
      });
    }
    prepare();
    const timer = window.setInterval(prepare, 60000);
    const unregister = registerWorkspaceFlush(flushArchive);
    return () => { stopped = true; window.clearInterval(timer); unregister(); };
  }, [native]);
  if (!native) return null;
  return <button className="editor-archive-open" type="button" title={path || "Редактор Підрозділу"}
    onClick={() => void openArchiveFolder()}>
    {(problem || status === "error") && <span role="status">Помилка архіву</span>}
    {status === "saving" ? <LoaderCircle size={16} className="spin" aria-label="Запис до архіву" /> : <FolderOpen size={16} />}
    Відкрити папку
  </button>;
}
