import { describe, expect, it, vi } from "vitest";
import { highlightPbdRow } from "./PbdPreviewPages";
import {
  buildPbdPreview, createPbdEvent, createPbdSectionFacts, createPbdWorkspace,
  pbdDocumentPages, pbdValidationIssues, type PbdDay, type PbdIssueTarget,
} from "./pbdModel";
import { locatePbdPreviewRow } from "./pbdPreviewNavigation";
import {
  createPbdCrew, createPbdMember, createPbdPeriod, createPbdStrip, createPbdTypedEvent, emptyPbdStructured,
} from "./pbdStructured";

const date = "2026-12-12";
const person = { id: "a", fullName: "ТЕСТ Ім’я", rank: "", position: "", callsign: "", unitName: "А" };
const empty = () => createPbdWorkspace(date, "А").days[date];
function inspect(day: PbdDay) {
  const preview = buildPbdPreview(day);
  const rows = pbdDocumentPages(day).flatMap((page) => page.split("\n"));
  const issues = pbdValidationIssues(day);
  const find = (target: PbdIssueTarget) => locatePbdPreviewRow(rows, preview, target);
  return { preview, issues, rows, find };
}

describe("Перехід з помилки в текст ПБД", () => {
  it("розрізняє однакові позначки пропуску та адресує рядки обчислюваних полів", () => {
    const day = empty();
    day.facts = createPbdSectionFacts();
    day.facts.active.enemy_actions = true;
    day.values.enemy_personnel = "Х";
    const { rows, issues, find } = inspect(day);
    expect(issues.every((issue) => find(issue) >= 0)).toBe(true);
    const position = issues.find((issue) => issue.field === "signer_position")!;
    expect(find(position)).toBe(rows.lastIndexOf("не заповнено"));
    expect(rows[find(issues.find((i) => i.field === "enemy_personnel")!)]).toContain("Х");
    expect(rows[find(issues.find((i) => i.message.includes("авіаційних ударів"))!)]).toMatch(/^авіаційних ударів/u);
    expect(rows[find(issues.find((i) => i.message.includes("чи проводив"))!)]).toContain("наступальні дії");
  });

  it("знаходить другий однаковий абзац 3.3 після групування та окремий період учасника", () => {
    const day = empty();
    const first = { ...createPbdCrew("А"), crewName: "Перший" };
    const member = createPbdMember(person, date);
    member.periods.push({ ...createPbdPeriod(date), endTime: "20:00" });
    const other = { ...createPbdCrew("А"), crewName: "Інший", inBro: true, broScope: "bro" as const, broUnit: "Б" };
    const second = { ...createPbdCrew("А"), crewName: "Другий", members: [member] };
    day.structured = { ...emptyPbdStructured(), modes: { flight_operations: "structured" },
      strips: [{ ...createPbdStrip(), name: "А", crews: [first, other, second] }] };
    const { rows, issues, find } = inspect(day);
    const duplicates = rows.flatMap((text, index) => text.endsWith("відомості про вильоти не внесено.") ? [index] : []);
    expect(duplicates).toHaveLength(3);
    const flights = issues.filter((i) => i.message.includes("чи були вильоти"));
    expect(flights.map(find)).toEqual(duplicates);
    expect(flights[1].message).toContain("Другий");
    const period = issues.find((i) => i.message.includes("період виходить"))!;
    expect(rows[find(period)]).toContain("20:00");
  });

  it("сортує події, зберігаючи адресу кожного запису в обох переглядах", () => {
    const day = empty();
    const last = { ...createPbdEvent(date), time: "19:17", text: "Перевірити цю подію" };
    const blank = createPbdEvent(date);
    day.events = [last, blank, { ...createPbdEvent(date), time: "09:00", text: "Текст\nДруга частина" }];
    const member = createPbdMember(person, date);
    member.periods[0].startTime = "";
    const event = { ...createPbdTypedEvent("recon", date, {}), time: "10:00", members: [member] };
    day.structured = { ...emptyPbdStructured(), events: [event] };
    const { rows, issues, find, preview } = inspect(day);
    const issue = issues.find((i) => i.eventId === last.id)!;
    const period = issues.find((i) => i.eventId === event.id && i.message.includes("дати та час"))!;
    expect(rows[find(period)]).toContain("час не вказано");
    expect(find(period)).toBeLessThan(find(issue));
    expect(rows[find(issue)]).toContain(last.text);
    expect(rows[find(issues.find((i) => i.eventId === blank.id)!)]).toContain("було проведено");
    const word = rows.map((line) => line.includes(last.text) ? "-" + line : line);
    expect(locatePbdPreviewRow(word, preview, issue)).toBe(find(issue));
    expect(preview.document).not.toHaveProperty("eventRows");
  });

  it("повторний клік продовжує підсвічування, очищення зупиняє таймер", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    const tokens = new Set<string>();
    const row = { classList: { add: (key: string) => tokens.add(key), remove: (key: string) => tokens.delete(key) },
      scrollIntoView: vi.fn() } as unknown as HTMLElement;
    try {
      const first = highlightPbdRow(row);
      vi.advanceTimersByTime(1500);
      first();
      const second = highlightPbdRow(row);
      expect(row.scrollIntoView).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(2000);
      expect(tokens.has("ps-highlight")).toBe(true);
      vi.advanceTimersByTime(500);
      expect(tokens.size).toBe(0);
      second();
      highlightPbdRow(row)();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
