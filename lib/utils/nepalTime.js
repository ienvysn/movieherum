const NEPAL_OFFSET_MINUTES = 5 * 60 + 45;
const NEPAL_TIME_ZONE = "Asia/Kathmandu";

export function parseNepalShowtime(value) {
  // Supabase returns these naive Nepal-local clock values with a UTC suffix.
  const match = String(value ?? "").match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|[+-]\d{2}:?\d{2})?$/
  );
  if (!match) {
    throw new RangeError(`Invalid Nepal showtime: ${value}`);
  }

  const [, yearText, monthText, dayText, hourText, minuteText, secondText = "00", millisecondText = ""] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const millisecond = Number(millisecondText.padEnd(3, "0") || "0");
  const calendarDate = new Date(Date.UTC(year, month - 1, day));

  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new RangeError(`Invalid Nepal showtime: ${value}`);
  }

  const utcMilliseconds = Date.UTC(
    year,
    month - 1,
    day,
    hour,
    minute,
    second,
    millisecond
  ) - NEPAL_OFFSET_MINUTES * 60 * 1000;
  return new Date(utcMilliseconds);
}

export function formatNepalShowtime(value, options) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: NEPAL_TIME_ZONE,
    ...options,
  }).format(parseNepalShowtime(value));
}

export function formatNepalDate(dateKey, options) {
  return formatNepalShowtime(`${dateKey}T12:00:00`, options);
}

export function getNepalDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: NEPAL_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function addNepalDays(dateKey, amount) {
  if (!Number.isInteger(amount)) {
    throw new RangeError(`Invalid Nepal day offset: ${amount}`);
  }

  parseNepalShowtime(`${dateKey}T00:00:00`);
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + amount));
  const nextYear = date.getUTCFullYear();
  const nextMonth = String(date.getUTCMonth() + 1).padStart(2, "0");
  const nextDay = String(date.getUTCDate()).padStart(2, "0");
  return `${nextYear}-${nextMonth}-${nextDay}`;
}
