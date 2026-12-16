import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import SharedCrewRegister, { readPreviousCrewRegister, trackCrewExport } from "./SharedCrewRegister";
import { createBlock, emptyPerson, personKey } from "./structure";
import type { SharedEditorBridge } from "./editorShared";
import { flightPlanExportName, projectFlightPlan } from "./flightPlan";
import type { CrewDocument } from "./crewRegister";
import { flushWorkspaceSaves, registerWorkspaceFlush } from "./workspaceClose";

function source(): SharedEditorBridge {
  const crew = { ...createBlock("crew"), id: "crew-a", name: "ЕКІПАЖ А", slots: 2, uavName: "Обліковий засіб" };
  return {
    unitName: "Підрозділ А", reportDate: "2026-12-09", ready: true, blocked: false, busy: false,
    commanderByBlock: {}, setUnitName: () => undefined, setReportDate: () => undefined,
    data: {
      blocks: [crew], positions: [], positionByBlock: {},
      peopleBySlot: {
        [personKey(crew.id, 0)]: { ...emptyPerson(crew.id), fullName: "АЛЬФА Іван", rank: "солдат" },
        [personKey(crew.id, 1)]: { ...emptyPerson(crew.id), fullName: "БЕТА Петро", rank: "сержант" },
      },
    },
  };
}

function render(value: SharedEditorBridge | null) {
  return renderToStaticMarkup(createElement(SharedCrewRegister, { source: value, onOpenData: () => undefined }));
}

function bodyCells(markup: string): string[] {
  const body = markup.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? "";
  return [...body.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((match) => match[1].replace(/<[^>]*>/g, ""));
}

describe("crew register shared source", () => {
  it("renders the shared data as a fourteen-column flight plan with explicit crew selection", () => {
    const value = source();
    const before = JSON.stringify(value.data);
    const markup = render(value);
    const cells = bodyCells(markup);
    expect(markup.match(/scope="col"/g)).toHaveLength(14);
    expect(cells).toHaveLength(14);
    expect(cells[1]).toBe("Підрозділ А");
    expect(cells[3]).toBe("ЕКІПАЖ А");
    expect(cells[5]).toBe("—");
    expect(cells[6]).toContain("АЛЬФА І.");
    expect(cells[6]).toContain("БЕТА П.");
    expect(markup).not.toContain("Редагувати у Даних");
    expect(markup).toContain("<h2>План польотів</h2>");
    expect(markup).not.toContain("Облік XLSX · 6 колонок");
    expect(markup).not.toContain("Заповнити тестові дані");
    expect(markup).not.toContain("<textarea");
    expect(markup).toContain('type="checkbox"');
    expect(markup).not.toContain('type="text"');
    expect(JSON.stringify(value.data)).toBe(before);
  });

  it.each([
    ["2026-12-15T10:00:00Z", "2026-12-16", "16.12.2026"],
    ["2026-12-30T21:59:59Z", "2026-12-31", "31.12.2026"],
    ["2026-12-30T22:00:00Z", "2027-01-01", "01.01.2027"],
    ["2026-06-29T21:00:00Z", "2026-07-01", "01.07.2026"],
    ["2028-02-28T16:00:00Z", "2028-02-29", "29.02.2028"],
    ["2026-03-28T21:30:00Z", "2026-03-29", "29.03.2026"],
  ])("shows and exports tomorrow in Kyiv at %s regardless of the BCS date", (now, iso, stamp) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(now));
      const value = source();
      const plan = projectFlightPlan(value);
      expect(plan.reportDate).toBe(iso);
      expect(flightPlanExportName(plan)).toBe(`Підрозділ А ${stamp} — План польотів.xlsx`);
      expect(render(value)).toContain(`<time dateTime="${iso}">${stamp}</time>`);
      expect(value.reportDate).toBe("2026-12-09");
      expect(projectFlightPlan({ ...value, reportDate: iso })).toEqual(plan);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses only a manually selected commander and reflects subsequent shared-data changes", () => {
    const value = source();
    value.commanderByBlock = { "crew-a": personKey("crew-a", 1) };
    expect(bodyCells(render(value))[5]).toContain("БЕТА П.");
    const updated = { ...value, data: { ...value.data, blocks: value.data.blocks.map((block) => ({ ...block, name: "ЕКІПАЖ Б" })) } };
    const markup = render(updated);
    expect(bodyCells(markup)[3]).toBe("ЕКІПАЖ Б");
    expect(bodyCells(markup)[5]).toContain("БЕТА П.");
    expect(markup).not.toContain("ЕКІПАЖ А");
  });

  it("does not render an empty default report over a blocked or loading source", () => {
    expect(render(null)).toContain("Завантаження спільних даних");
    expect(render({ ...source(), ready: false })).not.toContain("<table");
    const blocked = render({ ...source(), blocked: true });
    expect(blocked).not.toContain("<table");
    expect(blocked).not.toContain('role="alert"');
    expect(blocked).toContain("Спільні дані недоступні");
    expect(blocked).not.toContain("початкову чернетку збережено без змін");
  });

  it("keeps the empty table layout and sends users to the sole data editor", () => {
    const value = source();
    const markup = render({ ...value, data: { ...value.data, blocks: [], peopleBySlot: {} } });
    expect(markup.match(/scope="col"/g)).toHaveLength(14);
    expect(markup).toContain("Додайте екіпажі у вкладці «Дані»");
    expect(markup).not.toContain("Додати екіпаж</button>");
    expect(markup).not.toContain("Імпорт XLSX");
  });
});

describe("previous standalone crew register preservation", () => {
  it("retains all unfinished administrative cells and multiline text without changing the old payload", async () => {
    const previous: CrewDocument = { version: 1, reportDate: "2026-12-08", unitName: "Попередній підрозділ",
      rows: [{ id: "old-1", unit: "", aircraft: "Обліковий № 1", crew: "Попередній екіпаж", commander: "", members: "  ПРИКЛАД Іван\nТЕСТОВИЙ Петро\n" }] };
    const payload = JSON.stringify(previous);
    const result = await readPreviousCrewRegister(async () => payload);
    expect(result).toEqual({ document: previous });
    expect(payload).toBe(JSON.stringify(previous));
  });

  it("turns old-draft read or format failures into a separate warning", async () => {
    expect(await readPreviousCrewRegister(async () => { throw new Error("Не вдалося відкрити архів"); }))
      .toEqual({ document: null, error: "Не вдалося відкрити архів" });
    const damaged = await readPreviousCrewRegister(async () => "{broken");
    expect(damaged.document).toBeNull();
    expect(damaged.error).toBeTruthy();
  });

  it("does not show an absent or empty previous draft as an alternative data source", async () => {
    expect(await readPreviousCrewRegister(async () => null)).toEqual({ document: null });
    expect(await readPreviousCrewRegister(async () => JSON.stringify({ version: 1, reportDate: "2026-12-08", unitName: "", rows: [] })))
      .toEqual({ document: null });
  });
});

describe("waiting for crew exports before native close", () => {
  it("waits for both the save dialog and XLSX write while preventing a second export", async () => {
    let choosePath!: (path: string | null) => void;
    let finishWrite!: () => void;
    const dialog = new Promise<string | null>((resolve) => { choosePath = resolve; });
    const writing = new Promise<void>((resolve) => { finishWrite = resolve; });
    const pending = { current: null as Promise<void> | null };
    const write = vi.fn(async () => writing);
    const exportAction = vi.fn(async () => { if (await dialog) await write(); });
    const operation = trackCrewExport(pending, exportAction);
    const duplicate = vi.fn(async () => undefined);
    expect(trackCrewExport(pending, duplicate)).toBe(operation);
    const unregister = registerWorkspaceFlush(async () => { await pending.current; });
    try {
      let closed = false;
      const closing = flushWorkspaceSaves().then(() => { closed = true; });
      await Promise.resolve();
      expect(exportAction).toHaveBeenCalledOnce();
      expect(duplicate).not.toHaveBeenCalled();
      expect(closed).toBe(false);
      choosePath("administrative-example.xlsx");
      await Promise.resolve();
      expect(write).toHaveBeenCalledOnce();
      expect(closed).toBe(false);
      finishWrite();
      await closing;
      expect(closed).toBe(true);
      expect(pending.current).toBeNull();
    } finally { unregister(); }
  });

  it("releases close after dialog cancellation without writing and allows another export", async () => {
    let cancel!: () => void;
    const dialog = new Promise<void>((resolve) => { cancel = resolve; });
    const pending = { current: null as Promise<void> | null };
    const operation = trackCrewExport(pending, async () => dialog);
    const unregister = registerWorkspaceFlush(async () => { await pending.current; });
    try {
      let closed = false;
      const closing = flushWorkspaceSaves().then(() => { closed = true; });
      await Promise.resolve();
      expect(closed).toBe(false);
      cancel();
      await closing;
      await operation;
      expect(pending.current).toBeNull();
      const next = vi.fn(async () => undefined);
      await trackCrewExport(pending, next);
      expect(next).toHaveBeenCalledOnce();
    } finally { unregister(); }
  });

  it("keeps close rejected on an export failure and clears the operation for retry", async () => {
    let fail!: (error: Error) => void;
    const writing = new Promise<void>((_resolve, reject) => { fail = reject; });
    const pending = { current: null as Promise<void> | null };
    const operation = trackCrewExport(pending, async () => writing);
    const unregister = registerWorkspaceFlush(async () => { await pending.current; });
    try {
      let closed = false;
      const closing = flushWorkspaceSaves().then(() => { closed = true; });
      const assertion = expect(closing).rejects.toThrow("Export failed");
      fail(new Error("Export failed"));
      await assertion;
      await expect(operation).rejects.toThrow("Export failed");
      expect(closed).toBe(false);
      expect(pending.current).toBeNull();
      await trackCrewExport(pending, async () => undefined);
      expect(pending.current).toBeNull();
    } finally { unregister(); }
  });
});
