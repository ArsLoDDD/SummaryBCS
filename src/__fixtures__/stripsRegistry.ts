import type { PositionReadiness, UavType } from "../strips";
import {
  createEmptyStripsRegistry,
  createRegistryAssignment,
  createRegistryCrew,
  createRegistryPosition,
  type StripsRegistryData,
} from "../stripsRegistry";

export function createDemoStripsRegistry(reportDate: string): StripsRegistryData {
  const data = createEmptyStripsRegistry(reportDate);
  const crewCounts = [2, 2, 2, 1, 1, 0] as const;
  const readiness: ReadonlyArray<PositionReadiness> = ["БГ", "БГ", "Не БГ", "Не БГ", "БГ", "БГ"];
  const reasons = ["", "", "Несправність основного засобу", "Екіпаж виведено з позиції", "", ""] as const;
  const assets: Record<UavType, string> = {
    "ФПВ": "FPV 10, FPV 13",
    "ФПВ Перехоплювач": "FPV-перехоплювач",
    "Коптер": "Mavic 3T, Autel EVO II",
    "Бомбер": "Vampire",
    "Літаковий Розвідувальний": "Лелека-100",
    "Літаковий Ударний": "RAM II",
    "НРК": "НРК",
  };
  const plans: ReadonlyArray<{
    slug: string;
    strip: string;
    area: string;
    direction: string;
    slots: ReadonlyArray<readonly [string, string, UavType]>;
  }> = [
    {
      slug: "north", strip: "Смуга ПІВНІЧ", area: "ПІВНІЧНИЙ РАЙОН", direction: "Північний напрямок",
      slots: [
        ["СОКІЛ", "1 РУБАК", "ФПВ"], ["ВОВК", "2 РУБАК", "ФПВ"],
        ["ГРІМ", "3 РУБАК", "Бомбер"], ["ХОРТ", "4 РУБАК", "Бомбер"],
        ["ОРЛАН", "1 РУБАК", "Літаковий Розвідувальний"], ["БАСТІОН", "2 РУБАК", "Літаковий Розвідувальний"],
      ],
    },
    {
      slug: "east", strip: "Смуга СХІД", area: "СХІДНИЙ РАЙОН", direction: "Східний напрямок",
      slots: [
        ["РУБІН", "1 РУБАК", "Коптер"], ["ТІНЬ", "2 РУБАК", "Коптер"],
        ["СТРІЛА", "3 РУБАК", "ФПВ Перехоплювач"], ["БАРС", "4 РУБАК", "ФПВ Перехоплювач"],
        ["ФАНТОМ", "1 РУБАК", "Літаковий Ударний"], ["МАЯК", "2 РУБАК", "Літаковий Ударний"],
      ],
    },
    {
      slug: "south", strip: "Смуга ПІВДЕНЬ", area: "ПІВДЕННИЙ РАЙОН", direction: "Південний напрямок",
      slots: [
        ["БУРЯ", "3 РУБАК", "ФПВ"], ["СКЕЛЯ", "4 РУБАК", "ФПВ"],
        ["МОЛОТ", "Саперний взвод", "НРК"], ["ТИТАН", "Рота НРК", "НРК"],
        ["ВАМПІР", "1 РУБАК", "Бомбер"], ["ГРОМ", "2 РУБАК", "Бомбер"],
      ],
    },
    {
      slug: "west", strip: "Смуга ЗАХІД", area: "ЗАХІДНИЙ РАЙОН", direction: "Західний напрямок",
      slots: [
        ["КРИЛО", "3 РУБАК", "Літаковий Розвідувальний"], ["ДОЗОР", "4 РУБАК", "Літаковий Розвідувальний"],
        ["МАВІК", "1 РУБАК", "Коптер"], ["ОБРІЙ", "2 РУБАК", "Коптер"],
        ["ШЕРШЕНЬ", "3 РУБАК", "Літаковий Ударний"], ["ФУРІЯ", "4 РУБАК", "Літаковий Ударний"],
      ],
    },
  ];

  plans.forEach((plan, stripIndex) => {
    plan.slots.forEach(([code, unit, uavType], positionIndex) => {
      const positionId = `demo-position-${plan.slug}-${positionIndex + 1}`;
      const positionReadiness = readiness[positionIndex];
      const reason = reasons[positionIndex];
      data.positions.push({
        ...createRegistryPosition(),
        id: positionId,
        name: `ПОЗИЦІЯ ${code}`,
        strip: plan.strip,
        unit,
        uavType,
        readiness: positionReadiness,
        notReadyReason: reason,
        bro: `БРО-${stripIndex + 1}.${positionIndex + 1}`,
        area: plan.area,
        direction: plan.direction,
        note: positionIndex === 0 ? "Основна позиція. Чергування у дві зміни." : "",
      });
      for (let crewIndex = 0; crewIndex < crewCounts[positionIndex]; crewIndex += 1) {
        const crewId = `demo-crew-${plan.slug}-${positionIndex + 1}-${crewIndex + 1}`;
        data.crews.push({
          ...createRegistryCrew(),
          id: crewId,
          name: `${code}-${crewIndex + 1}`,
          unit,
          uavType,
          readiness: positionReadiness,
          notReadyReason: reason,
          duty: crewIndex % 2 === 0 ? "БЧ" : "Відпочинок після БЧ",
          assets: assets[uavType],
          note: crewIndex === 1 ? "Резервна зміна" : "",
        });
        data.assignments.push({
          ...createRegistryAssignment(),
          id: `demo-assignment-${plan.slug}-${positionIndex + 1}-${crewIndex + 1}`,
          crewId,
          positionId,
        });
      }
    });
  });

  ["ПІВНІЧ", "СХІД", "ПІВДЕНЬ", "ЗАХІД"].forEach((label, index) => data.crews.push({
    ...createRegistryCrew(),
    id: `demo-forming-${index + 1}`,
    name: `РЕЗЕРВ-${label}`,
    unit: `${index + 1} РУБАК`,
    uavType: "ФПВ Перехоплювач",
    readiness: "Формується",
    duty: "Формується",
    assets: "Комплект формується",
    note: "Комплектування особового складу",
  }));
  ["Саперний взвод", "1 РУБАК", "2 РУБАК", "3 РУБАК"].forEach((unit, index) => data.crews.push({
    ...createRegistryCrew(),
    id: `demo-loose-${index + 1}`,
    name: `МАНЕВР-${index + 1}`,
    unit,
    uavType: "НРК",
    readiness: "БГ",
    duty: index % 2 === 0 ? "БЧ" : "Відпочинок після БЧ",
    assets: "НРК",
    note: "Очікує призначення на позицію",
  }));

  return data;
}
