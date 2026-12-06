/**
 * Times — spec §15: store all times in UTC; display in Asia/Dhaka.
 * Scheduled publish uses Asia/Dhaka.
 */
export const DHAKA_TZ = "Asia/Dhaka";

export function formatDhaka(
  date: Date | string,
  options: Intl.DateTimeFormatOptions = {}
): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: DHAKA_TZ,
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...options,
  }).format(d);
}

export function formatDhakaDate(date: Date | string): string {
  return formatDhaka(date, { hour: undefined, minute: undefined });
}

/** "2026-12-06 11:44" in Dhaka — for audit log display. */
export function dhakaTimestamp(date: Date | string = new Date()): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: DHAKA_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")} Dhaka`;
}

/** Parse a "YYYY-MM-DDTHH:mm" value entered in Asia/Dhaka into a UTC Date. */
export function dhakaLocalToUtc(local: string): Date {
  // Compute the Dhaka offset for the given date by round-tripping through Intl.
  const [datePart, timePart = "00:00"] = local.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  const [hh, mm] = timePart.split(":").map(Number);
  const asUtc = new Date(Date.UTC(y, m - 1, d, hh, mm));
  const dhaka = new Intl.DateTimeFormat("en-US", {
    timeZone: DHAKA_TZ,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(asUtc);
  const get = (t: string) => Number(dhaka.find((p) => p.type === t)?.value ?? 0);
  const dhakaAsUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  const offsetMs = dhakaAsUtc - asUtc.getTime();
  return new Date(asUtc.getTime() - offsetMs);
}

/** Format a UTC instant as a "YYYY-MM-DDTHH:mm" value in Asia/Dhaka,
 *  for datetime-local inputs (the inverse of dhakaLocalToUtc). */
export function dhakaToLocalInput(date: Date | string | null | undefined): string {
  if (!date) return "";
  const d = typeof date === "string" ? new Date(date) : date;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: DHAKA_TZ,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}
