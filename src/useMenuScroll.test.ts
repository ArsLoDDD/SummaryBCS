import { describe, expect, it } from "vitest";
import { revealMenuOption } from "./useMenuScroll";

describe("scrolling inside editor dropdowns", () => {
  const menu = (scrollTop = 0) => ({ clientHeight: 200, scrollHeight: 2500, scrollTop });

  it("shows the actual selected row on open even after wrapping and disabled rows", () => {
    const list = menu();
    revealMenuOption(list, { offsetTop: 1572, offsetHeight: 56 }, true);
    expect(list.scrollTop).toBe(1500);
  });

  it("clamps centering to the first and last page", () => {
    const list = menu(900);
    revealMenuOption(list, { offsetTop: 5, offsetHeight: 40 }, true);
    expect(list.scrollTop).toBe(0);
    revealMenuOption(list, { offsetTop: 2455, offsetHeight: 40 }, true);
    expect(list.scrollTop).toBe(2300);
  });

  it("only nudges the list when arrow navigation crosses an edge", () => {
    const list = menu(500);
    revealMenuOption(list, { offsetTop: 610, offsetHeight: 40 }, false);
    expect(list.scrollTop).toBe(500);
    revealMenuOption(list, { offsetTop: 680, offsetHeight: 40 }, false);
    expect(list.scrollTop).toBe(520);
    revealMenuOption(list, { offsetTop: 490, offsetHeight: 40 }, false);
    expect(list.scrollTop).toBe(490);
  });

  it("keeps the beginning of a tall row visible on a short portal menu", () => {
    const list = { ...menu(), clientHeight: 90 };
    revealMenuOption(list, { offsetTop: 500, offsetHeight: 130 }, true);
    expect(list.scrollTop).toBe(500);
  });

  it("does not move hidden menus and resets a short filtered list", () => {
    const list = { ...menu(450), clientHeight: 0 };
    revealMenuOption(list, { offsetTop: 200, offsetHeight: 38 }, true);
    expect(list.scrollTop).toBe(450);
    Object.assign(list, { clientHeight: 100, scrollHeight: 100 });
    revealMenuOption(list, { offsetTop: 58, offsetHeight: 38 }, true);
    expect(list.scrollTop).toBe(0);
  });
});
