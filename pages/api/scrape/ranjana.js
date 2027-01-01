import { sendAlert } from "../../../lib/utils/alert";
import { supabase } from "../../../lib/supabaseAdmin";
import { normalizeTitle } from "../../../lib/utils/normalize";
import { createScrapeRun, getTargetDates, toMonthFirst } from "../../../lib/utils/scrape";

export const dynamic = "force-dynamic";

function convertTime12to24(time12h) {
  const [time, modifier] = (time12h || "").split(" ");
  let [hours, minutes] = (time || "").split(":");
  if (!hours || !minutes) return null;

  if (hours === "12") hours = "00";
  if (modifier && modifier.toUpperCase() === "PM") {
    hours = parseInt(hours, 10) + 12;
  }

  return `${hours.toString().padStart(2, "0")}:${minutes}:00`;
}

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
  const isOfferDay = dayOfWeek === 3 || dayOfWeek === 4;
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 5 || dayOfWeek === 6;

  if (isOfferDay) return 175;
  if (isWeekend) return isMorning ? 200 : 400;
  return isMorning ? 150 : 300;
}

export default async function handler(req, res) {
  const authHeader = req.headers.authorization;
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  try {
    console.log("🚀 Starting Ranjana Cineplex Scrape...");

    const targetDates = getTargetDates();
    const run = createScrapeRun(supabase, "Ranjana");

    const { data: allCinemas, error: cineError } = await supabase
      .from("cinemas")
      .select("id, mall_name, chain_name, location_url");

    if (cineError || !allCinemas) {
      throw new Error(`Could not load cinemas from DB: ${cineError?.message}`);
    }

    for (const iso of targetDates) {
      const display = toMonthFirst(iso);
      console.log(`\n📅 Scraping Ranjana Cineplex for date: ${display}`);

      const fetchRes = await fetch(
        "https://www.ranjanacineplex.com/showtimings/GetMovieDetailList",
        {
          method: "POST",
          cache: "no-store",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json, text/javascript, */*; q=0.01",
            "X-Requested-With": "XMLHttpRequest",
            Referer: "https://www.ranjanacineplex.com/showtimings",
            Origin: "https://www.ranjanacineplex.com",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          },
          body: new URLSearchParams({ ShowDate: display }).toString(),
        }
      );

      if (!fetchRes.ok) {
        console.error(`❌ Failed to fetch from Ranjana API: ${fetchRes.status}`);
        await sendAlert(`Failed to fetch from Ranjana API. Status: ${fetchRes.status}`);
        return res.status(500).json({
          success: false,
          message: `Ranjana API down (Status: ${fetchRes.status})`,
          error: await fetchRes.text(),
        });
      }

      const movies = await fetchRes.json();
      if (!Array.isArray(movies) || movies.length === 0) {
        console.log(`No movies found for ${display}. Skipping.`);
        continue;
      }

      console.log(`🎬 Picked up ${movies.length} movies from Ranjana Cineplex.`);

      run.markCovered(iso);

      for (const movie of movies) {
        const cleanTitle = normalizeTitle(movie.MovieName || movie.Movie);
        if (!cleanTitle) continue;

        const posterUrl = movie.PostImage
          ? movie.PostImage.startsWith("http")
            ? movie.PostImage
            : `https://www.ranjanacineplex.com/images/cinema/movies/poster/${movie.PostImage}`
          : null;

        const movieRecord = await run.saveMovie({
          title: cleanTitle,
          poster_url: posterUrl,
          genre: movie.Genre,
          duration: formatDuration(movie.Duration),
          release_date: movie.ReleaseDate,
        });

        if (!movieRecord) continue;

        let cinemaMatch = allCinemas.find((dbCine) => {
          const dbNameClean = dbCine.mall_name?.toLowerCase().trim() || "";
          return (
            dbNameClean.includes("ranjana") ||
            dbCine.chain_name === "Ranjana Cineplex"
          );
        });

        if (!cinemaMatch) {
          const locationName = "Ranjana Cineplex";
          console.log(`✨ Creating missing cinema in DB: "${locationName}"`);
          const { data: newCinema, error: createErr } = await supabase
            .from("cinemas")
            .insert({
              mall_name: locationName,
              chain_name: "Ranjana Cineplex",
            })
            .select()
            .single();

          if (createErr || !newCinema) {
            run.fail(`could not create cinema: ${createErr?.message}`);
            continue;
          }
          cinemaMatch = newCinema;
          allCinemas.push(newCinema);
        }

        const showDateIso = movie.ShowDate || iso;
        const showDateObj = new Date(`${showDateIso}T00:00:00`);
        const dayOfWeek = showDateObj.getDay();

        for (const screen of movie.ShowScreens || []) {
          for (const show of screen.Shows || []) {
            const time24 = convertTime12to24(show.StartTime);
            if (!time24) continue;

            const hourInt = parseInt(time24.split(":")[0], 10);
            const bookingUrl = `https://www.ranjanacineplex.com/showdetail/${show.ShowID}`;

            await run.saveShow({
                movie_id: movieRecord.id,
                cinema_id: cinemaMatch.id,
                start_time: `${showDateIso}T${time24}`,
                price: getTicketPrice(dayOfWeek, hourInt) + (movie.RollQuality === "3D" ? 50 : 0),
                booking_url: bookingUrl,
              });
          }
        }
      }
    }

    const result = await run.finish();
    return res.status(result.success ? 200 : 500).json(result);
  } catch (error) {
    console.error("💥 Critical Scraper Error:", error.message);
    await sendAlert(`Critical error in ranjana.js: ${error.message}`);
    return res.status(500).json({ success: false, error: error.message });
  }
}
