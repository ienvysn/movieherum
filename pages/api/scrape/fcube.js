import { sendAlert } from "../../../lib/utils/alert";
import { supabase } from "../../../lib/supabaseAdmin";
import { getNepalDateKey } from "../../../lib/utils/nepalTime";
import { normalizeTitle } from "../../../lib/utils/normalize";
import { createScrapeRun, getTargetDates } from "../../../lib/utils/scrape";
import { parseFcubeHome } from "../../../lib/fcube";

export const dynamic = "force-dynamic";

const SITE_URL = "https://fcubecinemas.com";

export default async function handler(req, res) {
  const authHeader = req.headers.authorization;
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  try {
    console.log("🚀 Starting FCube Cinemas Scrape...");
    const run = createScrapeRun(supabase, "FCube");

    const fetchRes = await fetch(`${SITE_URL}/`, {
      cache: "no-store",
      headers: {
        "Accept": "text/html",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
      }
    });
    if (!fetchRes.ok) throw new Error(`FCube returned ${fetchRes.status}`);

    const movies = parseFcubeHome(await fetchRes.text(), getNepalDateKey());

    const { data: cinema, error: cineError } = await supabase
      .from("cinemas")
      .select("id")
      .eq("mall_name", "FCube Cinemas")
      .single();
    if (cineError) throw new Error(`Could not load FCube cinema from DB: ${cineError.message}`);

    // One page holds the full schedule, so a day without a tab has no shows yet.
    getTargetDates().forEach(run.markCovered);

    for (const movie of movies) {
      const title = normalizeTitle(movie.title);
      if (!title) continue;

      const movieRecord = await run.saveMovie({
        title,
        poster_url: movie.image ? new URL(movie.image, SITE_URL).toString() : null,
        genre: movie.genre,
      });
      if (!movieRecord) continue;

      for (const show of movie.shows) {
        await run.saveShow({
          movie_id: movieRecord.id,
          cinema_id: cinema.id,
          start_time: show.startTime,
          price: show.price,
          booking_url: show.path ? `https://www.fcubecinemas.com${show.path}` : null,
        });
      }
    }

    const result = await run.finish();
    return res.status(result.success ? 200 : 500).json(result);
  } catch (error) {
    console.error("💥 Critical Scraper Error:", error.message);
    await sendAlert(`Critical error in fcube.js: ${error.message}`);
    return res.status(500).json({ success: false, error: error.message });
  }
}
