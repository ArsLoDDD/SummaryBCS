const DAY = 24 * 60;

function minutes(value: string) {
  if (typeof value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)) {
    throw new Error("Введіть час у форматі ГГ:ХХ.");
  }
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

function clock(value: number) {
  const hours = Math.floor((value % DAY) / 60);
  return String(hours).padStart(2, "0") + ":" + String(value % 60).padStart(2, "0");
}

/** Wall-clock boundaries in minutes. Only the full day ends with an inclusive 23:59. */
export function splitClockRange(start: string, end: string, count: number): Array<{
  start: string; end: string; startDay: number; endDay: number;
}> {
  const from = minutes(start), to = minutes(end);
  if (from === to) throw new Error("Початок і кінець мають відрізнятися.");
  if (!Number.isSafeInteger(count) || count < 1) throw new Error("Укажіть додатну цілу кількість відрізків.");
  const fullDay = from === 0 && to === DAY - 1;
  const duration = fullDay ? DAY : (to - from + DAY) % DAY;
  if (count > duration) throw new Error("На кожен відрізок потрібна хоча б одна хвилина.");

  // Round cumulative boundaries, so adjacent intervals meet without drift.
  const boundary = (i: number) => from + Math.floor(i * duration / count);
  return Array.from({ length: count }, (_, index) => {
    const a = boundary(index);
    const b = fullDay && index + 1 === count ? DAY - 1 : boundary(index + 1);
    return { start: clock(a), end: clock(b), startDay: Math.floor(a / DAY), endDay: Math.floor(b / DAY) };
  });
}
