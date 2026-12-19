import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";

type Menu = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;
type Option = Pick<HTMLElement, "offsetTop" | "offsetHeight">;

// Both lists are positioned containers. Their children’s offsets already include
// padding and wrapped rows, and changing scrollTop here never scrolls the page.
export function revealMenuOption(menu: Menu, option: Option, center: boolean) {
  const height = menu.clientHeight;
  if (!height || !option.offsetHeight) return;
  const top = option.offsetTop;
  const bottom = top + option.offsetHeight;
  let target = menu.scrollTop;
  if (center || option.offsetHeight >= height) target = top - Math.max(0, (height - option.offsetHeight) / 2);
  else if (top < target) target = top;
  else if (bottom > target + height) target = bottom - height;
  else return;
  menu.scrollTop = Math.max(0, Math.min(menu.scrollHeight - height, target));
}

export function useMenuScroll(
  menuRef: RefObject<HTMLElement>, open: boolean, index: number, count: number, placement?: CSSProperties,
) {
  const activeRef = useRef<HTMLButtonElement>(null);
  const hovered = useRef(false);
  const previous = useRef<HTMLElement | null>(null);

  const placed = placement === undefined || !!placement.position;
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const option = activeRef.current;
    if (!open || !menu || !option || !placed) {
      previous.current = null;
    } else {
      if (!hovered.current || menu !== previous.current) revealMenuOption(menu, option, menu !== previous.current);
      previous.current = menu;
    }
    hovered.current = false;
  }, [open, index, count, menuRef, placed, placement?.maxHeight, placement?.width]);

  // Moving the mouse over a partially visible row must not move it under the pointer.
  return { activeRef, hovered };
}
