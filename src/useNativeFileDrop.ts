import { useEffect, useRef } from "react";
import { type DragDropEvent, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

export function useNativeFileDrop(active: boolean, onEvent: (event: DragDropEvent) => void) {
  const handler = useRef(onEvent);
  useEffect(() => { handler.current = onEvent; }, [onEvent]);

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let stopListening: (() => void) | undefined;
    try {
      void getCurrentWebviewWindow().onDragDropEvent((event) => handler.current(event.payload))
        .then((unlisten) => {
          if (disposed) unlisten();
          else stopListening = unlisten;
        })
        .catch(() => undefined);
    } catch {
      // У браузерному перегляді API вікна Tauri недоступне.
    }
    return () => {
      disposed = true;
      stopListening?.();
    };
  }, [active]);
}
