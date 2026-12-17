import { sendAlert } from "../../../lib/utils/alert";
import { supabase } from "../../../lib/supabase";
import { normalizeTitle } from "../../../lib/utils/normalize";

export const dynamic = "force-dynamic";

const WEBSITE_URL = "https://bigmovies.com.np";
const API_URL = "https://bigmovies.pvsage.com/api";
const COMPANY_IDX = "com_7cv3iKr5GY3fWjPSk9P2jG";
const CINEMA_HALL_IDX = "cin_eB2JKWd9WhBjLLopCnmVzR";

const HEADERS = {
  Accept: "application/json",
  "Content-Type": "application/json",
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
  // The tenant API resolves the website config from Origin, while the app
  // identifies itself with these two headers. Missing any of them returns 401.
  Origin: WEBSITE_URL,
  Referer: `${WEBSITE_URL}/`,
  companyIdx: COMPANY_IDX,
  cinemaHall: CINEMA_HALL_IDX,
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

function getTicketPrice(dayOfWeek, hourInt) {
  const isMorning = hourInt < 11;
  const isKnockoff = dayOfWeek === 3 || dayOfWeek === 4;
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 5 || dayOfWeek === 6;

  if (isKnockoff) return 185;
  if (isWeekend) return isMorning ? 185 : 350;
  return isMorning ? 185 : 300;
}

export default async function handler(req, res) {
  const authHeader = req.headers.authorization;
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  try {
    console.log("🚀 Starting Big Movies Scrape...");

    const targetDates = [];
    for (let i = 0; i < 4; i++) {
      const d = new Date();
      d.setDate(d.getDate() + i);
      const yyyy = d.getFullYear();
      const mm = (d.getMonth() + 1).toString().padStart(2, "0");
      const dd = d.getDate().toString().padStart(2, "0");
      targetDates.push(`${yyyy}-${mm}-${dd}`);
    }

    const { data: allCinemas, error: cineError } = await supabase
      .from("cinemas")
      .select("id, mall_name, chain_name, location_url");

    if (cineError || !allCinemas) {
      throw new Error(`Could not load cinemas from DB: ${cineError?.message}`);
    }

    let totalMoviesProcessed = 0;

    for (const isoDate of targetDates) {
      console.log(`\n📅 Scraping Big Movies for date: ${isoDate}`);

      const url = new URL(`${API_URL}/cinema/nowshowing/`);
      url.searchParams.set("cinema_hall", CINEMA_HALL_IDX);
      url.searchParams.set("show_date", isoDate);

      const fetchRes = await fetch(url, {
        method: "GET",
        cache: "no-store",
        headers: HEADERS,
      });

      if (!fetchRes.ok) {
        console.error(`❌ Failed to fetch from Big Movies API: ${fetchRes.status}`);
        await sendAlert(`Failed to fetch from Big Movies API. Status: ${fetchRes.status}`);
        return res.status(200).json({
          success: false,
          message: `Big Movies API down (Status: ${fetchRes.status})`,
          error: await fetchRes.text(),
        });
      }

      const jsonResponse = await fetchRes.json();
      const movies = Array.isArray(jsonResponse?.data) ? jsonResponse.data : [];

      if (movies.length === 0) {
        console.log(`No movies found for ${isoDate}. Skipping.`);
        continue;
      }

      console.log(`🎬 Picked up ${movies.length} movies from Big Movies.`);
      totalMoviesProcessed += movies.length;

      for (const movie of movies) {
        const cleanTitle = normalizeTitle(movie.name);
        if (!cleanTitle) continue;

        const { data: movieRecord, error: mError } = await supabase
          .from("movies")
          .upsert(
            {
              title: cleanTitle,
              poster_url: movie.poster || null,
              genre: movie.genre || null,
              duration: formatDuration(movie.duration),
              release_date: movie.release_date
                ? movie.release_date.split("T")[0]
                : null,
            },
            { onConflict: "title" }
          )
          .select()
          .single();

        if (mError || !movieRecord) {
          console.log(`⏩ Skipping movie ${cleanTitle}: ${mError?.message}`);
          continue;
        }

        let cinemaMatch = allCinemas.find((dbCine) => {
          const dbNameClean = dbCine.mall_name?.toLowerCase().trim() || "";
          return (
            dbNameClean.includes("big movies") ||
            dbNameClean.includes("city center") ||
            dbCine.chain_name === "Big Movies"
          );
        });

        if (!cinemaMatch) {
          console.log(`✨ Creating missing cinema in DB: Big Movies`);
          const { data: newCinema, error: createErr } = await supabase
            .from("cinemas")
            .insert({
              mall_name: "Big Movies",
              chain_name: "Big Movies",
            })
            .select()
            .single();

          if (createErr || !newCinema) {
            console.error(`❌ Failed to auto-create cinema "Big Movies":`, createErr?.message);
            continue;
          }
          cinemaMatch = newCinema;
          allCinemas.push(newCinema);
        }

        for (const show of movie.showinfo || []) {
          // show_start_date_time is local Nepal time, e.g. "2026-12-17 17:00".
          const startTime = show.show_start_date_time?.replace(" ", "T");
          if (!startTime) continue;

          if (
            show.show_ended ||
            show.show_status === "expired" ||
            show.show_status === "sold"
          ) {
            continue;
          }

          const hourInt = parseInt(startTime.slice(11, 13), 10);
          const dayOfWeek = new Date(`${isoDate}T00:00:00`).getDay();

          const bookingUrl = `${WEBSITE_URL}/movie/${movie.idx}/booking/${show.show_idx}`;

          const { error: sError } = await supabase.from("showtimes").upsert(
            {
              movie_id: movieRecord.id,
              cinema_id: cinemaMatch.id,
              start_time: `${startTime}:00`,
              price: getTicketPrice(dayOfWeek, hourInt),
              booking_url: bookingUrl,
            },
            { onConflict: "movie_id, cinema_id, start_time" }
          );

          if (sError) {
            console.error(`❌ DB Error for ${cleanTitle}:`, sError.message);
          }
        }
      }
    }

    return res.status(200).json({
      success: true,
      message: `Sync Completed. Processed ${totalMoviesProcessed} movies across ${targetDates.length} days.`,
    });
  } catch (error) {
    console.error("💥 Critical Scraper Error:", error.message);
    await sendAlert(`Critical error in bigmovies.js: ${error.message}`);
    return res.status(500).json({ success: false, error: error.message });
  }
}
