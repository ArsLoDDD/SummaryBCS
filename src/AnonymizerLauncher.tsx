import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LoaderCircle, ShieldCheck } from "lucide-react";
import { notifyTransient } from "./notifications";
import "./anonymizerLaunch.css";

// The same Summary bundle runs in two windows. Only a native label can switch
// its desktop workspace. The hash is for the Vite browser preview only.
export function isAnonymizerWindow() {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window
    ? getCurrentWindow().label === "anonymizer"
    : window.location.hash === "#anonymizer";
}

export async function launchAnonymizer() {
  if ("__TAURI_INTERNALS__" in window) {
    await invoke<void>("open_anonymizer");
    return;
  }
  const target = new URL(window.location.href);
  target.search = "";
  target.hash = "anonymizer";
  window.open(target.href, "_blank", "noopener,noreferrer");
}

export default function AnonymizerLauncher() {
  const [launching, setLaunching] = useState(false);
  async function launch() {
    setLaunching(true);
    try {
      await launchAnonymizer();
    } catch {
      notifyTransient("error", "Не вдалося відкрити вікно знеособлення документів.");
    } finally {
      setLaunching(false);
    }
  }
  return <button className="summary-anonymizer-open" type="button" disabled={launching}
    title="Знеособлення документів в окремому вікні" onClick={launch}>
    {launching ? <LoaderCircle size={17} className="spin" aria-hidden="true" /> : <ShieldCheck size={17} aria-hidden="true" />}
    Знеособлення документів
  </button>;
}
