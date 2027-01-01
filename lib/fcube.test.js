import assert from "node:assert/strict";
import test from "node:test";
import { parseFcubeHome } from "./fcube.js";

const tab = (id, month, day) =>
  `<div class="ms-thumb" data-id="${id}"><span>${month}</span> <span>${day}</span></div>`;
const card = (id, title, cube, time) => `<div id="${id}"><div class="posterCard">
  <div class="movie-header"><span class="text-white">${title}</span></div>
  <div class="cube-details"><span>${cube}</span>
    <a class="show-time" data-movie="/show/1/x/${id}">${time}</a>
    <a class="show-time">11:00 PM SOLD OUT</a></div></div></div>`;

test("keeps each tab's own shows and rolls the year over", () => {
  const html =
    tab("tab_1", "Dec", "31") + tab("tab_2", "Jan", "01") +
    card("tab_1", "King", "Cube 1", "08:30 AM") +
    card("tab_2", "Jumanji: IN 3D", "Cube 3", "12:15 PM");
  const shows = parseFcubeHome(html, "2026-12-31").flatMap((movie) => movie.shows);

  assert.deepEqual(shows, [
    { startTime: "2026-12-31T08:30:00", price: 240, path: "/show/1/x/tab_1" },
    { startTime: "2027-01-01T12:15:00", price: 660, path: "/show/1/x/tab_2" },
  ]);
});
