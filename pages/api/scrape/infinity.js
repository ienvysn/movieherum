import { sendAlert } from "../../../lib/utils/alert";
import { supabase } from "../../../lib/supabaseAdmin";
import { normalizeTitle } from "../../../lib/utils/normalize";
import { createScrapeRun, getTargetDates, toMonthFirst } from "../../../lib/utils/scrape";

export const dynamic = "force-dynamic";

function convertTime12to24(time12h) {
  const [time, modifier] = time12h.split(" ");
  let [hours, minutes] = time.split(":");
  if (hours === "12") {
    hours = "00";
  }
  if (modifier === "PM") {
    hours = parseInt(hours, 10) + 12;
  }
  return `${hours.toString().padStart(2, "0")}:${minutes}:00`;
}



export default async function handler(req, res) {
  const authHeader = req.headers.authorization;
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  try {
    console.log("🚀 Starting Infinity Movies Scrape...");


    const targetDates = getTargetDates();
    const run = createScrapeRun(supabase, "Infinity");

    const { data: allCinemas, error: cineError } = await supabase
      .from("cinemas")
      .select("id, mall_name, chain_name, location_url");

    if (cineError || !allCinemas) {
      throw new Error(`Could not load cinemas from DB: ${cineError?.message}`);
    }

    for (const isoDate of targetDates) {
      const showDate = toMonthFirst(isoDate);
      console.log(`\n📅 Scraping Infinity Movies for date: ${showDate}`);

      const payload = new URLSearchParams();

      payload.append("ShowDate", showDate);
      payload.append("locationID", "0");
      payload.append("screens", "1,2");

      const fetchRes = await fetch(
        "https://infinitymovies.com.np/nowshowingandupcoming/GetNowShowingDate",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
            "X-Requested-With": "XMLHttpRequest",
            Referer: "https://infinitymovies.com.np/",
            Origin: "https://infinitymovies.com.np",
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",

          },
          body: payload.toString(),
        }
      );

      if (!fetchRes.ok) {
        console.error(`❌ Failed to fetch from Infinity Movies API: ${fetchRes.status}`);
        await sendAlert(`Failed to fetch from Infinity Movies API. Status: ${fetchRes.status}`);
        return res.status(500).json({
            success: false,
            message: `Infinity Movies API down (Status: ${fetchRes.status})`,
            error: await fetchRes.text()
        });
      }

      let movies = [];
      try {
        movies = await fetchRes.json();
      } catch (e) {
        run.fail(`invalid JSON for ${showDate}`);
        continue;
      }

      if (!Array.isArray(movies) || movies.length === 0) {
        console.log(`No movies found for ${showDate}. Skipping.`);
        continue;
      }

      console.log(`🎬 Picked up ${movies.length} movies from Infinity Movies.`);

      run.markCovered(isoDate);

      for (const movie of movies) {
        const cleanTitle = normalizeTitle(movie.Movie);
        if (!cleanTitle) {
          console.log("⏩ Skipping Infinity movie with empty title:", movie?.Movie);
          continue;
        }

        const movieRecord = await run.saveMovie({
              title: cleanTitle,
              poster_url: movie.PostImage
                ? `https://infinitymovies.com.np/images/movie/${movie.PostImage}`
                : null,
              genre: movie.MovieGenre || null,
            });

        if (!movieRecord) continue;

        const locationName = "Infinity Movies";

        let cinemaMatch = allCinemas.find((dbCine) => {
          const dbNameClean = dbCine.mall_name?.toLowerCase().trim() || "";
          return (
            dbNameClean.includes("infinity") ||
            dbCine.chain_name === "Infinity Movies"
          );
        });

        if (!cinemaMatch) {
          console.log(`✨ Creating missing cinema in DB: "${locationName}"`);
          const { data: newCinema, error: createErr } = await supabase
            .from("cinemas")
            .insert({
              mall_name: locationName,
              chain_name: "Infinity Movies",
            })
            .select()
            .single();

          if (createErr || !newCinema) {
            run.fail(`could not create cinema: ${createErr?.message}`);
            continue;
          } else {
            console.log(`✅ Successfully created cinema: "${newCinema.mall_name}"`);
            cinemaMatch = newCinema;
            allCinemas.push(newCinema);
          }
        }

        const showList = movie.ShowList || [];

        for (const show of showList) {
          const time24 = convertTime12to24(show.StartTime);
          const startTimeIso = `${isoDate}T${time24}`;
          const hourInt = parseInt(time24.split(":")[0], 10);

          // Booking URL
          const bookingUrl = `https://infinitymovies.com.np/showdetail/${show.ShowID}`;

          // Ticket pricing (same for Screen 1 & 2)
          const showDateObj = new Date(isoDate);
          const dayOfWeek = showDateObj.getDay(); // 0=Sun,...6=Sat
          const isMorning = hourInt < 10;

          //               Sun  Mon  Tue  Wed  Thu  Fri  Sat
          const morning = [150, 150, 150, 150, 150, 150, 150];
          const afternoon = [300, 250, 150, 150, 250, 300, 300];

          const surcharge3D = movie.RollQuality === "3D" ? 50 : 0;
          const ticketPrice =
            (isMorning ? morning[dayOfWeek] : afternoon[dayOfWeek]) + surcharge3D;

          await run.saveShow({
              movie_id: movieRecord.id,
              cinema_id: cinemaMatch.id,
              start_time: startTimeIso,
              price: ticketPrice,
              booking_url: bookingUrl,
            });
        }
      }
    }

    const result = await run.finish();
    return res.status(result.success ? 200 : 500).json(result);
  } catch (error) {
    console.error("💥 Critical Scraper Error:", error.message);
    await sendAlert(`Critical error in infinity.js: ${error.message}`);
    return res.status(500).json({ success: false, error: error.message });
  }
}
