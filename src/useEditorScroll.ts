import { useCallback, useRef, type UIEvent } from "react";

export type EditorScrollMemory = Map<string, { top: number; left: number }>;

/** The tables unmount on tab changes. Keep offsets outside React state so
 * scrolling a large roster does not trigger a render or a draft write. */
export function useEditorScroll(memory: EditorScrollMemory, key: string) {
  const element = useRef<HTMLElement | null>(null);
  const restore = useCallback(() => {
    const node = element.current;
    if (!node) return;
    const saved = memory.get(key);
    node.scrollTop = saved?.top ?? 0;
    node.scrollLeft = saved?.left ?? 0;
  }, [memory, key]);

  const ref = useCallback((node: HTMLElement | null) => {
    element.current = node;
    restore();
  }, [restore]);

  function onScroll(event: UIEvent<HTMLElement>) {
    const { scrollTop, scrollLeft } = event.currentTarget;
    memory.set(key, { top: scrollTop, left: scrollLeft });
  }

  function resetTop() {
    if (element.current) element.current.scrollTop = 0;
    memory.set(key, { top: 0, left: element.current?.scrollLeft ?? 0 });
  }

  return { bindings: { ref, onScroll }, element, restore, resetTop };
}
