import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BcsDocumentSettings } from "./BcsDataPanel";
import { brAdministrativeDefaults } from "./brRequisites";
import BrFormFields from "./BrFormFields";
import { readPbdWorkspace } from "./PbdWorkspace";
import PbdSignerPicker from "./PbdSignerPicker";
import { createPbdWorkspace, openPbdDate } from "./pbdModel";
import { pbdSignerDefaults } from "./documentSigner";

const settings = { signerPosition: "Керівник відділу", signerRank: "капітан", signerFullName: "Олена ПРИКЛАД" };
const first = "2026-12-08";
const second = "2026-12-09";

describe("shared default signer", () => {
  it("uses the same settings in new BR and PBD documents and shows a settings shortcut in each", async () => {
    const onChange = vi.fn();
    const panel = renderToStaticMarkup(<BcsDocumentSettings documentRequisites={settings} onDocumentRequisitesChange={onChange} />);
    expect(panel).toContain("Основний підписант БР і ПБД");
    const br = brAdministrativeDefaults({ documentRequisites: settings });
    const pbd = (await readPbdWorkspace(async () => null, "", first, settings)).days[first].values;
    expect(br["{{Посада підписанта}}"]).toBe(pbd.signer_position);
    expect(br["{{Звання підписанта}}"]).toBe(pbd.signer_rank);
    expect(br["{{Підписант}}"]).toBe([pbd.signer_given_name, pbd.signer_surname].join(" "));
    const forms = [
      <BrFormFields key="br" values={br} signerDefaults={settings} onOpenSignerSettings={onChange} acknowledgements={[]}
        onFieldChange={onChange} onFieldsChange={onChange} onAcknowledgementsChange={onChange} disabled={false} />,
      <PbdSignerPicker key="pbd" date={first} values={pbd} settings={settings} onOpenSignerSettings={onChange} onApply={onChange} disabled={false}>
        <span>Редагування</span>
      </PbdSignerPicker>,
    ];
    for (const form of forms) {
      const html = renderToStaticMarkup(form);
      expect(html).toContain("Основний підписант");
      expect(html).toContain("Відкрити параметри основного підписанта");
      expect(html).toContain("З параметрів");
      expect(html).toContain(settings.signerFullName);
      expect(html).toContain(settings.signerPosition);
      expect(html).toContain(settings.signerRank);
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  it("restores saved reports as written, including intentional blanks, and takes fresh defaults only on creation", async () => {
    const original = createPbdWorkspace(first, "", settings);
    original.days[first].values.signer_position = "";
    original.days[first].values.signer_surname = "ТИМЧАСОВА";
    const current = { ...settings, signerFullName: "Іван ЗРАЗОК" };
    const restored = await readPbdWorkspace(async () => JSON.stringify(original), "", first, current);
    expect(restored).toEqual(original);
    const next = openPbdDate(restored, second, "", current);
    expect(next.days[second].values).toMatchObject({ signer_given_name: "Іван", signer_surname: "ЗРАЗОК", signer_position: settings.signerPosition });
    expect(openPbdDate(next, first, "", current).days[first]).toEqual(original.days[first]);
  });

  it("offers explicit restoration for an empty historical report without changing its values", () => {
    const onApply = vi.fn();
    const html = renderToStaticMarkup(<PbdSignerPicker date={first} values={{}} settings={settings} onApply={onApply} disabled={false}>
      <span>Редагування</span>
    </PbdSignerPicker>);
    expect(html).toContain("Щоб додати основного підписанта");
    expect(html).toContain("Відновити підписанта ПБД з параметрів");
    expect(onApply).not.toHaveBeenCalled();
  });

  it("does not mix older temporary signatures into empty or partial new settings", () => {
    const state = createPbdWorkspace(first, "", settings);
    const empty = openPbdDate(state, second, "").days[second].values;
    expect(Object.keys(empty).filter((key) => key.startsWith("signer_"))).toEqual([]);
    const partial = openPbdDate(state, second, "", { signerFullName: "ЗРАЗОК Іван" }).days[second].values;
    expect(partial).toMatchObject({ signer_given_name: "Іван", signer_surname: "ЗРАЗОК", signer_position: "", signer_rank: "" });
    expect(state.days[first].values).toMatchObject(pbdSignerDefaults(settings));
  });
});
