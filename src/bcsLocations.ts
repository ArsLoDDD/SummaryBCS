import statuses from "./shared/bcs-location-statuses.json";

export const MAX_LOCATIONS = 1_000;
export const MAX_LOCATION_LENGTH = 100;

export function normalizeLocationName(value: string): string {
  return value.replace(/[\s\u0085]+/gu, " ").trim();
}

export function locationKey(value: string): string {
  return normalizeLocationName(value).toLocaleUpperCase("uk-UA");
}

export function validLocationName(value: unknown): value is string {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}\u2028\u2029\ufffe\uffff]/u.test(value)) return false;
  const name = normalizeLocationName(value);
  return !!name && Array.from(name).length <= MAX_LOCATION_LENGTH;
}

// A standing assignment is separate from today's "Де знаходиться" code.
// Empty text means that the person counts towards "На місці".
const away = new Map(Object.entries(statuses).map(([key, value]) => [locationKey(key), value]));
export function locationStatus(location: string): string {
  return away.get(locationKey(location)) ?? "";
}

export function normalizeLocations(names: readonly string[]): string[] {
  const distinct = new Map<string, string>();
  for (const name of names) {
    const key = locationKey(name);
    if (key && !distinct.has(key)) distinct.set(key, normalizeLocationName(name));
  }
  return [...distinct.values()];
}
