import "./env.mjs";
import { normalizeTitle } from "../lib/utils/normalize.js";
import { createScrapeRun } from "../lib/utils/scrape.js";

const { supabase } = await import("../lib/supabaseAdmin.js");

const API_URL = "https://api-prod.inicinemas.com/api/v1/shows";
// Kathmandu Valley only: INI's location name -> cinemas.mall_name. To expand, add a line.
const LOCATIONS = {
  "iNi NB Center": "NB Center",
  "iNi Lotse": "iNi Lotse",
  "iNi Bishwojyoti": "iNi Bishwojyoti",
};

function formatDuration(minutes) {
  const value = Number(minutes);
  if (!value || Number.isNaN(value)) return null;
  const hours = Math.floor(value / 60);
  const mins = value % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}min`;
  if (hours > 0) return `${hours}h`;
  return `${mins}min`;
}

async function getData(path) {
  const res = await fetch(`${API_URL}${path}`, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`INI returned ${res.status} for ${path}`);
  return (await res.json()).data;
}

const run = createScrapeRun(supabase, "INI");

try {
  const dates = await getData("/active-dates");

  const { data: cinemas, error } = await supabase
    .from("cinemas")
    .select("id, mall_name")
    .eq("chain_name", "Ini Cinemas")
    .in("mall_name", Object.values(LOCATIONS));
  if (error) throw new Error(`Could not load cinemas from DB: ${error.message}`);

  const cinemaIds = new Map(
    Object.entries(LOCATIONS).map(([location, mall]) => {
      const cinema = cinemas.find((c) => c.mall_name === mall);
      if (!cinema) throw new Error(`Cinema "${mall}" is missing from the DB`);
      return [location, cinema.id];
    })
  );

  for (const date of dates.slice(0, 5)) {
    const schedule = await getData(`/city-schedule?date=${date}`);
    const shows = Object.values(schedule || {})
      .flat()
      .filter((show) => cinemaIds.has(show.location_name?.trim()));
    if (shows.length > 0) run.markCovered(date);

    for (const show of shows) {
      if (show.status === "CLOSED" || show.booking_enabled === false) continue;
      const title = normalizeTitle(show.movie?.title);
      if (!title) continue;

      const movie = await run.saveMovie({
        title,
        poster_url: show.movie.movie_poster || show.movie.movie_banner,
        genre: show.movie.genre,
        duration: formatDuration(show.movie.duration),
        synopsis: show.movie.description,
        director: show.movie.director,
        release_date: show.movie.release_date,
      });
      if (!movie) continue;

      await run.saveShow({
        movie_id: movie.id,
        cinema_id: cinemaIds.get(show.location_name.trim()),
        start_time: `${show.show_date}T${show.start_time}`,
        price: null, // INI publishes no prices.
        booking_url: `https://inicinemas.com/movie/${show.movie.slug || title.replace(/ /g, "-")}?date=${show.show_date}`,
      });
    }
  }
} catch (error) {
  run.fail(error.message);
}

const result = await run.finish();
if (!result.success) process.exitCode = 1;
