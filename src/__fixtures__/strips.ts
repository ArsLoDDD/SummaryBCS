import {
  createCrew,
  createGroup,
  createPosition,
  createStrip,
  syncCrewSystemNote,
  syncPositionSystemNote,
  upperUk,
  type CrewDuty,
  type CrewReadiness,
  type PositionReadiness,
  type StripCrew,
  type StripGroup,
  type StripPosition,
  type StripsReport,
  type UavType,
  type WorkStrip,
} from "../strips";

export function createDemoStripsReport(reportDate: string): StripsReport {
  const crew = (
    name: string,
    readiness: CrewReadiness,
    duty: CrewDuty,
    assets: string,
    notReadyReason = "",
    note = "",
  ): StripCrew => ({
    ...createCrew(),
    name,
    readiness,
    notReadyReason,
    duty,
    assets,
    note,
  });
  const position = (
    name: string,
    readiness: PositionReadiness,
    bro: string,
    area: string,
    direction: string,
    crews: StripCrew[],
    notReadyReason = "",
    note = "",
  ): StripPosition => syncPositionSystemNote({
    ...createPosition(),
    name,
    readiness,
    notReadyReason,
    bro,
    area: upperUk(area),
    direction,
    note,
    crews,
  });
  const group = (
    unit: string,
    uavType: UavType,
    positions: StripPosition[],
    looseCrews: StripCrew[] = [],
  ): StripGroup => ({
    ...createGroup(),
    unit,
    uavType,
    positions,
    looseCrews: looseCrews.map((value) => syncCrewSystemNote(value, true)),
  });
  const strip = (name: string, groups: StripGroup[]): WorkStrip => ({ ...createStrip(name), groups });

  return {
    version: 1,
    reportDate,
    strips: [
      strip("Смуга ПІВНІЧ", [
        group("1 РУБАК", "Літаковий Розвідувальний", [
          position(
            "ПОЗИЦІЯ СОКІЛ",
            "БГ",
            "БРО-1",
            "Північний район",
            "Північний напрямок",
            [
              crew("СОКІЛ-1", "БГ", "БЧ", "Лелека-100, Mavic 3T"),
              crew(
                "СОКІЛ-2",
                "БГ",
                "Відпочинок після БЧ",
                "Лелека-100",
              ),
            ],
            "",
            "Основна розвідувальна позиція",
          ),
        ]),
        group("2 РУБАК", "Бомбер", [
          position(
            "ПОЗИЦІЯ ГРІМ",
            "Не БГ",
            "БРО-2",
            "Північно-східний район",
            "Північно-східний напрямок",
            [crew("ГРІМ-1", "Не БГ", "Відпочинок після БЧ", "Vampire", "Очікується ремонт засобу")],
            "Очікується ремонт засобу",
          ),
        ], [crew("ГРІМ-2", "Формується", "Формується", "Vampire")]),
      ]),
      strip("Смуга ЦЕНТР", [
        group("3 РУБАК", "ФПВ", [
          position(
            "ПОЗИЦІЯ БУРЯ",
            "БГ",
            "БРО-3",
            "Центральний район",
            "Центральний напрямок",
            [
              crew("БУРЯ-1", "БГ", "БЧ", "FPV 10, FPV 13"),
              crew(
                "БУРЯ-2",
                "БГ",
                "Відпочинок після БЧ",
                "FPV 10",
              ),
            ],
          ),
        ]),
        group("Саперний взвод", "НРК", [
          position(
            "ПОЗИЦІЯ ІНЖЕНЕР",
            "БГ",
            "БРО-4",
            "Центральний район",
            "Інженерний напрямок",
            [],
            "",
            "Позиція без закріпленого екіпажу",
          ),
        ]),
      ]),
      strip("Смуга ПІВДЕНЬ", [
        group(
          "4 РУБАК",
          "ФПВ Перехоплювач",
          [],
          [
            crew(
              "ВАРТА-1",
              "БГ",
              "БЧ",
              "FPV-перехоплювач",
              "",
              "Очікує визначення позиції",
            ),
          ],
        ),
      ]),
    ],
  };
}
