export function localDate(now: Date, timezone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(now);
}

export function toInstant(date: string, time: string, timezone: string) {
  const base = new Date(`${date}T${time}:00Z`);
  const formatter = new Intl.DateTimeFormat("en", { timeZone: timezone, timeZoneName: "longOffset" });
  const offsetAt = (instant: Date) =>
    formatter.formatToParts(instant).find(part => part.type === "timeZoneName")?.value.slice(3) || "+00:00";
  const corrected = new Date(`${date}T${time}:00${offsetAt(base)}`);
  return `${date}T${time}:00${offsetAt(corrected)}`;
}

const timeChoices = Array.from({ length: 18 }, (_, index) =>
  `${String(9 + Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`);

export function timesFor(date: string, duration: number, timezone: string) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (!date || day === 0 || day === 6) return [];
  const now = Date.now();
  return timeChoices.filter((time, index) =>
    index * 30 + duration <= 540 && Date.parse(toInstant(date, time, timezone)) > now);
}

export function formatTime(value: string, timezone: string) {
  return new Intl.DateTimeFormat("en", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

export function formatDay(value: string, timezone: string) {
  return new Intl.DateTimeFormat("en", {
    timeZone: timezone, weekday: "short", month: "short", day: "numeric", year: "numeric",
  }).format(new Date(value));
}
