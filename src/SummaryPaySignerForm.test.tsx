import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SummaryPaySignerForm } from "./SummaryPaySignerForm";
import type { CommandGroup } from "./summaryPayCommand";
import { payCommandRole } from "./summaryPayCommandRoles";
import type { PayRow, PaySigner } from "./summaryPayTypes";

const row: PayRow = {
  id: "person:МАКЕТ ОЛЕНА", fullName: "МАКЕТ Олена", rank: "капітан", unit: "Управління батальйону",
  cells: [], firstSeen: "", lastSeen: "",
};
const group: CommandGroup = { ...payCommandRole("Група розвідки"), members: ["Група розвідки"],
  candidates: [{ ...row, kind: "acting", unavailable: true }] };
const signer: PaySigner = { id: "existing", unit: group.key, kind: "acting", personId: row.id,
  position: "ТВО начальника штабу батальйону", fullName: row.fullName, rank: row.rank };

function render(initial?: PaySigner, rows = [row]) {
  return renderToStaticMarkup(<SummaryPaySignerForm group={group} rows={rows} initial={initial}
    onSave={vi.fn()} onCancel={vi.fn()} />);
}

describe("Картка підписанта", () => {
  it("пропонує людину з таблиці лише за запитом і не відправляє форму рапорту", () => {
    const html = render();
    expect(html).toContain("Вибрати з таблиці виплат");
    expect(html).toContain('value="Начальник штабу"');
    expect(html).not.toContain(row.fullName);
    expect(html).not.toMatch(/<form|type="submit"/u);
    expect(html).toMatch(/disabled="">Створити підписанта/u);
  });

  it("зберігає ручні реквізити підписанта без запису у виплатах", () => {
    const html = render({ ...signer, personId: undefined }, []);
    expect(html).toContain(signer.position);
    expect(html).toContain(signer.fullName);
    expect(html).not.toMatch(/readonly|disabled|Вибрати з таблиці/u);
  });

  it("не дає підмінити ПІБ пов’язаної людини без явного переходу на ручне введення", () => {
    const html = render(signer);
    expect(html).toMatch(/readonly="" value="МАКЕТ Олена"/u);
    expect(html).toContain("Ввести вручну");
    expect(html).toContain("Управління батальйону");
    expect(html).toContain("позначка про відсутність");
    expect(html).not.toContain("disabled");
  });

  it("вимагає перевибрати зниклий або перейменований запис", () => {
    for (const rows of [[], [{ ...row, fullName: "ІНША Олена" }]]) {
      const html = render(signer, rows);
      expect(html).toContain('role="alert"');
      expect(html).toMatch(/disabled="">Зберегти зміни/u);
    }
  });
});
