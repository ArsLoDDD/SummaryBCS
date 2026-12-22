import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { newSummaryPay } from "./summaryPayModel";
import * as storage from "./summaryPayStorage";
import { createSummaryPayDraft } from "./useSummaryPayDraft";
import { flushWorkspaceSaves, registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import type { PayPbdFile } from "./summaryPayTypes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const native = vi.mocked(invoke);
const state = (month: string) => ({ ...newSummaryPay(), month, defaultStart: "2026-01-01" });
const variant = "payments-summary";
const writes = () => native.mock.calls.filter(([cmd]) => cmd === "save_workspace_draft");

describe("independent Summary payments draft", () => {
  beforeEach(() => { vi.useFakeTimers(); native.mockReset().mockResolvedValue(null); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("closes during analysis only after persisting new dates and unchosen versions, even with no roster yet", async () => {
    const report = (fileName: string, date: string, reason: string): PayPbdFile => ({
      kind: "pbd", fileName, date, warnings: [], facts: [{ fullName: "ПРИКЛАД Тест", date, reason, status: null }],
    });
    const first = report("01.doc", "2026-11-01", "Один");
    const second = report("02.doc", "2026-11-02", "Два");
    const revision = report("02.docx", "2026-11-02", "Інша версія");
    const draft = createSummaryPayDraft(true);
    await draft.load();
    const pending = { current: null as Promise<void> | null };
    const unregister = registerWorkspaceFlush(async () => { await pending.current; await draft.flush(); });
    let finish!: () => void;
    const reading = new Promise<void>((resolve) => { finish = resolve; });
    try {
      const importTask = trackWorkspaceOperation(pending, async () => {
        await reading;
        await draft.storeAnalysis([first, second, revision].map((file) => ({ file, fileName: file.fileName })));
      });
      const closed = vi.fn();
      const closing = flushWorkspaceSaves().then(closed);
      await vi.advanceTimersByTimeAsync(1);
      expect(closed).not.toHaveBeenCalled();
      finish();
      await Promise.all([importTask, closing]);
      expect(writes()).toHaveLength(1);
      expect(draft.getSnapshot().status).toBe("saved");
      const saved = (writes()[0][1] as { payload: string }).payload;
      native.mockResolvedValueOnce(saved);
      const fresh = createSummaryPayDraft(true);
      await fresh.load();
      expect(fresh.getSnapshot().state).toMatchObject({ month: "2026-11", files: [first], review: [second, revision] });
      expect(writes()).toHaveLength(1);
    } finally { unregister(); }
  });

  it("does not announce a successful import after a failed write, retains it for retry", async () => {
    const draft = createSummaryPayDraft(true);
    await draft.load();
    native.mockRejectedValueOnce("Немає місця");
    const file: PayPbdFile = { kind: "pbd", fileName: "A.doc", date: "2026-11-01", warnings: ["Уточнити"], facts: [] };
    await expect(draft.storeAnalysis([{ file, fileName: file.fileName }])).rejects.toBe("Немає місця");
    expect(draft.getSnapshot()).toMatchObject({ status: "failed", state: { files: [file] } });
    await draft.flush();
    expect(writes()[0]).toEqual(writes()[1]);
    expect(draft.getSnapshot().status).toBe("saved");
  });

  it("shares a single read across StrictMode mounts and never writes a mere view", async () => {
    const view = state("2026-11");
    native.mockResolvedValueOnce(storage.serializeSummaryPay(view));
    const draft = createSummaryPayDraft(true);
    const read = draft.load();
    expect(draft.load()).toBe(read);
    expect(() => draft.update(view)).toThrow();
    await read;
    expect(draft.getSnapshot()).toMatchObject({ loaded: true, state: view, status: "saved" });
    await draft.load();
    await draft.flush();
    expect(native).toHaveBeenCalledExactlyOnceWith("load_workspace_draft", { variant });
  });

  it.each(["{", '{"version":999}', "null"])("blocks writing after a damaged read %s, then allows an explicit reload", async (input) => {
    native.mockResolvedValueOnce(input).mockResolvedValueOnce(null)
      .mockResolvedValueOnce(storage.serializeSummaryPay(state("2026-11")));
    const draft = createSummaryPayDraft(true);
    await draft.load();
    expect(draft.getSnapshot()).toMatchObject({ loaded: false, status: "failed" });
    expect(() => draft.update(state("2026-10"))).toThrow();
    await draft.load();
    await draft.flush();
    expect(native).toHaveBeenCalledTimes(1);
    draft.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(draft.getSnapshot()).toMatchObject({ loaded: false, status: "failed" });
    draft.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(draft.getSnapshot()).toMatchObject({ loaded: true, status: "saved", state: state("2026-11") });
    expect(writes()).toHaveLength(0);
  });

  it("coalesces rapid edits and saves the latest immediately when closing during debounce", async () => {
    const draft = createSummaryPayDraft(true);
    await draft.load();
    const off = registerWorkspaceFlush(draft.flush);
    try {
      draft.update(state("2026-09"));
      await vi.advanceTimersByTimeAsync(250);
      const latest = state("2026-10");
      draft.update(latest);
      expect(writes()).toHaveLength(0);
      await Promise.all([flushWorkspaceSaves(), flushWorkspaceSaves()]);
      await vi.advanceTimersByTimeAsync(900);
      expect(writes()).toEqual([["save_workspace_draft", { variant, payload: storage.serializeSummaryPay(latest) }]]);
      expect(draft.getSnapshot().status).toBe("saved");
    } finally { off(); }
  });

  it("drains edits accepted while an earlier close is waiting without marking a stale edit saved", async () => {
    const draft = createSummaryPayDraft(true);
    await draft.load();
    const statuses: string[] = [];
    const off = draft.subscribe(() => statuses.push(draft.getSnapshot().status));
    let resolve!: () => void;
    native.mockImplementationOnce(() => new Promise<void>((done) => { resolve = done; }));
    draft.update(state("2026-09"));
    const closing = draft.flush();
    draft.update(state("2026-10"));
    draft.update(state("2026-11"));
    resolve();
    await closing;
    off();
    expect(statuses).toEqual(["saving", "saving", "saving", "saved"]);
    expect(writes()).toHaveLength(2);
    expect(writes()[1][1]).toEqual({ variant, payload: storage.serializeSummaryPay(state("2026-11")) });
  });

  it("shows save failures, blocks a failed close and retries the same bytes", async () => {
    const draft = createSummaryPayDraft(true);
    await draft.load();
    native.mockRejectedValueOnce("Диск").mockRejectedValueOnce("Диск");
    draft.update(state("2026-10"));
    await vi.advanceTimersByTimeAsync(400);
    expect(draft.getSnapshot()).toMatchObject({ status: "failed", loaded: true, error: expect.stringContaining("Диск") });
    await expect(draft.flush()).rejects.toBe("Диск");
    draft.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(draft.getSnapshot()).toMatchObject({ status: "saved", error: "" });
    expect(writes()).toHaveLength(3);
    expect(writes()[0]).toEqual(writes()[2]);
  });

  it("preflights source files before replacing the current roster and does not re-parse every day edit", async () => {
    const draft = createSummaryPayDraft(true);
    await draft.load();
    const restore = vi.spyOn(storage, "restoreSummaryPay");
    const next = state("2026-09");
    next.files.push({ kind: "bcs", fileName: "БЧС.xlsx", date: "2026-09-12", warnings: [],
      people: [{ fullName: "ПРИКЛАД Петро", unit: "Підрозділ", rank: "", position: "", location: "ВІДП" }] });
    draft.update(next);
    draft.update({ ...next, defaultStart: "2026-09-01" });
    expect(restore).toHaveBeenCalledOnce();
    const current = draft.getSnapshot();
    expect(() => draft.update({ ...next, files: [...next.files, ...next.files] })).toThrow();
    expect(draft.getSnapshot()).toBe(current);
    await draft.flush();
    expect(writes()).toEqual([["save_workspace_draft", { variant, payload: storage.serializeSummaryPay(current.state) }]]);
  });

  it("rejects an oversized UTF-8 import before replacing the pending and visible drafts", async () => {
    const draft = createSummaryPayDraft(true);
    await draft.load();
    const before = state("2026-09");
    draft.update(before);
    vi.spyOn(storage, "serializeSummaryPay").mockReturnValueOnce("Ї".repeat(10 * 1024 * 1024 + 1));
    expect(() => draft.update(state("2026-10"))).toThrow(/20 МБ/);
    expect(draft.getSnapshot().state).toBe(before);
    await draft.flush();
    expect(writes()).toEqual([["save_workspace_draft", { variant, payload: storage.serializeSummaryPay(before) }]]);
  });

  it("keeps a browser preview isolated from native saves", async () => {
    const draft = createSummaryPayDraft(false);
    const next = state("2026-11");
    await draft.load();
    draft.update(next);
    await draft.flush();
    expect(draft.getSnapshot()).toMatchObject({ loaded: true, native: false, state: next });
    expect(native).not.toHaveBeenCalled();
  });

  it("rejects partial month and date inputs instead of saving a draft that cannot reopen", async () => {
    const draft = createSummaryPayDraft(true);
    await draft.load();
    const { state } = draft.getSnapshot();
    expect(() => draft.update({ ...state, month: "0001-04" })).toThrow(/місяць/);
    expect(() => draft.update({ ...state, defaultStart: "2026-02-29" })).toThrow(/дату/);
    await draft.flush();
    expect(writes()).toHaveLength(0);
    expect(draft.getSnapshot().state).toBe(state);
  });
});
