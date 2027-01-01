import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTitle } from "./normalize.js";
import { createScrapeRun, findStaleShows, toMonthFirst } from "./scrape.js";

const row = (start_time, movie_id = "m") => ({ movie_id, cinema_id: "c", start_time });

test("only unlisted shows on covered dates are stale", () => {
  const db = [
    row("2027-01-01T10:00:00+00:00"),
    row("2027-01-01T13:00:00+00:00"),
    row("2027-01-02T10:00:00+00:00"),
  ];
  const stale = findStaleShows(db, [row("2027-01-01T10:00:00")], new Set(["2027-01-01"]));
  assert.deepEqual(stale, [db[1]]);
});

test("an empty or failed scrape reports failure and never touches the database", async () => {
  const untouchable = { from: () => assert.fail("database was used") };
  const empty = await createScrapeRun(untouchable, "Test").finish();
  assert.equal(empty.success, false);
});

test("formats month-first dates", () => {
  assert.equal(toMonthFirst("2027-01-31"), "01-31-2027");
});

test("format and dubbing labels do not split a movie", () => {
  for (const title of [
    "Avengers: Doomsday",
    "3D: Avengers: Doomsday",
    "Avengers: Doomsday:IN 3D (PG)",
    "3D: Hindi Dubbed: Avengers: Doomsday",
  ]) {
    assert.equal(normalizeTitle(title), "avengers doomsday");
  }
  assert.equal(normalizeTitle("Hindi Medium"), "hindi medium");
  assert.equal(normalizeTitle("Made in Nepal"), "made in nepal");
});
