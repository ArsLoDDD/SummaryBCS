import { describe, expect, it } from "vitest";
import { overviewNames } from "./pbdOverviewNames";
import ranks from "./shared/bcs-ranks.json";

describe("overviewNames", () => {
  it("keeps the rank and spelling from each mention, including all BCS rank labels", () => {
    const fullName = "ТЕСТЕНКО-001 Макет Прикладович";
    for (const rank of Object.values(ranks).flat()) {
      expect(overviewNames("-" + rank + " " + fullName + " – з 18:01 год;")).toEqual([{ rank, fullName }]);
    }
  });

  it("extracts people after roles and inside prose without including the surrounding text", () => {
    expect(overviewNames("До управління боєм на КСП «Зразок» залучено старшого сержанта КОВАЛЯ Івана Івановича та " +
      "молодшого лейтенанта БОНДАРЯ Юрія Андрійовича, водія — солдата ПЕТРОВА.")).toEqual([
      { rank: "старшого сержанта", fullName: "КОВАЛЯ Івана Івановича" },
      { rank: "молодшого лейтенанта", fullName: "БОНДАРЯ Юрія Андрійовича" },
      { rank: "солдата", fullName: "ПЕТРОВА" },
    ]);
    expect(overviewNames("Охорону забезпечував солдат Петров з 08:00 до 18:00")).toEqual([{ rank: "солдат", fullName: "Петров" }]);
    expect(overviewNames("Оператор БпЛА ПЕТРОВ Іван Петрович")).toEqual([{ rank: "", fullName: "ПЕТРОВ Іван Петрович" }]);
  });

  it("accepts bullets, initials, hyphens, word processor spacing and anonymized names", () => {
    expect(overviewNames("• ст. солд.\u00a0ЛУК’ЯНЕНКО-РУДЕНКО\tА. Б. (1 РУБАК);\r\n" +
      "2) капітан медичної служби І.І. САВЧУК; — штаб‑сержант ПРИКЛАД-002 Мар’яна Іванівна;\n" +
      "солдат ЗРАЗОК Ім’я; солдат ТЕСТ Тест Тест.")).toEqual([
      { rank: "ст. солд.", fullName: "ЛУК’ЯНЕНКО-РУДЕНКО А. Б." },
      { rank: "капітан медичної служби", fullName: "І.І. САВЧУК" },
      { rank: "штаб‑сержант", fullName: "ПРИКЛАД-002 Мар’яна Іванівна" },
      { rank: "солдат", fullName: "ЗРАЗОК Ім’я" },
      { rank: "солдат", fullName: "ТЕСТ Тест Тест" },
    ]);
  });

  it("accepts unranked names and retains separate mentions without guessing a missing rank", () => {
    expect(overviewNames("КСП «Тест» – Петров, Іванов; ПЕТРЕНКО Іван, ПЕТРЕНКО Петро; ПРИКЛАД Макет", true)).toEqual([
      { rank: "", fullName: "Петров" }, { rank: "", fullName: "Іванов" },
      { rank: "", fullName: "ПЕТРЕНКО Іван" }, { rank: "", fullName: "ПЕТРЕНКО Петро" }, { rank: "", fullName: "ПРИКЛАД Макет" },
    ]);
    expect(overviewNames("Чергував ПЕТРЕНКО Іван Миколайович на КСП «Зразок».")).toEqual([
      { rank: "", fullName: "ПЕТРЕНКО Іван Миколайович" },
    ]);
    expect(overviewNames("Охорона КСП «Зразок» Іванов", true)).toEqual([{ rank: "", fullName: "Іванов" }]);
    expect(overviewNames("Петренко")).toEqual([]);
  });

  it("ignores headings, localities, team and equipment names even in list context", () => {
    for (const text of [
      "І. Вступ", "М. Київ", "С. Зайцеве", "Вильотів", "3.3. Управління боєм. Охорона КСП «ЛЕВ»", "Відомості відсутні.",
      "Зі стартової позиції «ІВАНОВ Іван» екіпажем “ПЕТРЕНКО Петро” у складі:",
      "БпЛА «ПЕТРЕНКО Петро», DJI Mavic, s/n TEST001; FPV Сапсан",
      "У районі н.п. Івана Франка та села Богдана Хмельницького", "Н.П. Івана Франка",
      "ПІДР-ТЕСТ-001, смуга оборони 000 обр ТрО", "В період з 18:01 год по 18:00 год.",
      "-особу не вказано – період не вказано;", "Всього залучено 3 солдата.",
    ]) expect(overviewNames(text, true), text).toEqual([]);
  });
});
