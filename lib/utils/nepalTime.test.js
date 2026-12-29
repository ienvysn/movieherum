import assert from "node:assert/strict";
import test from "node:test";
import {
  addNepalDays,
  formatNepalDate,
  formatNepalShowtime,
  getNepalDateKey,
  parseNepalShowtime,
} from "./nepalTime.js";

test("parses database timestamps as Nepal-local showtimes", () => {
  const showtime = parseNepalShowtime("2026-12-28T11:00:00+00:00");

  assert.equal(showtime.toISOString(), "2026-12-28T05:15:00.000Z");
  assert.equal(
    formatNepalShowtime("2026-12-28T11:00:00+00:00", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }),
    "11:00 AM"
  );
});

test("keeps the live QFX source time when formatting its stored row", () => {
  const storedTime = "2026-12-29T11:30:00+00:00";

  assert.equal(
    formatNepalShowtime(storedTime, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
    "11:30"
  );
});

test("calculates the cinema-local date across the UTC date boundary", () => {
  assert.equal(getNepalDateKey(new Date("2026-12-27T20:00:00.000Z")), "2026-12-28");
  assert.equal(addNepalDays("2026-12-31", 1), "2027-01-01");
  assert.equal(
    formatNepalDate("2026-12-28", { weekday: "short", day: "numeric", month: "short" }),
    "Mon, Dec 28"
  );
});

test("rejects malformed or impossible showtimes", () => {
  assert.throws(() => parseNepalShowtime("2026-02-30T11:00:00+00:00"), RangeError);
  assert.throws(() => parseNepalShowtime("not-a-date"), RangeError);
});
