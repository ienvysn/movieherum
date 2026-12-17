import { sendAlert } from "../../../lib/utils/alert";
import { supabase } from "../../../lib/supabase";
import { normalizeTitle } from "../../../lib/utils/normalize";
import { fetchTMDBDetails } from "../../../lib/tmdb.js";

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

    const targetDates = [];
    for (let i = 0; i < 4; i++) {
      const d = new Date();
      d.setDate(d.getDate() + i);
      const yyyy = d.getFullYear();
      const mm = (d.getMonth() + 1).toString().padStart(2, "0");
      const dd = d.getDate().toString().padStart(2, "0");
      targetDates.push({ display: `${mm}-${dd}-${yyyy}`, iso: `${yyyy}-${mm}-${dd}` });
    }

    const { data: allCinemas, error: cineError } = await supabase
      .from("cinemas")
      .select("id, mall_name, chain_name, location_url");

    if (cineError || !allCinemas) {
      throw new Error(`Could not load cinemas from DB: ${cineError?.message}`);
    }

    let totalMoviesProcessed = 0;
    const enrichedTitles = new Set();

    for (const { display, iso } of targetDates) {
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
        return res.status(200).json({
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
      totalMoviesProcessed += movies.length;

      for (const movie of movies) {
        const cleanTitle = normalizeTitle(movie.MovieName || movie.Movie);
        if (!cleanTitle) continue;

        const { data: existingMovie } = await supabase
          .from("movies")
          .select("tmdb_id, details_source")
          .eq("title", cleanTitle)
          .maybeSingle();

        let tmdbData = null;
        if (!existingMovie?.tmdb_id && !enrichedTitles.has(cleanTitle)) {
          tmdbData = await fetchTMDBDetails(cleanTitle);
          enrichedTitles.add(cleanTitle);
        }

        const posterUrl = movie.PostImage
          ? movie.PostImage.startsWith("http")
            ? movie.PostImage
            : `https://www.ranjanacineplex.com/images/cinema/movies/poster/${movie.PostImage}`
          : null;

        const { data: movieRecord, error: mError } = await supabase
          .from("movies")
          .upsert(
            {
              title: cleanTitle,
              // Keep a richer TMDB poster once the movie has been enriched.
              ...(existingMovie?.details_source === "TMDB" && existingMovie?.tmdb_id
                ? {}
                : { poster_url: posterUrl || tmdbData?.poster_url || null }),
              genre: movie.Genre || tmdbData?.genre || null,
              duration: formatDuration(movie.Duration) || tmdbData?.duration || null,
              release_date: tmdbData?.release_date || movie.ReleaseDate || null,
              ...(tmdbData
                ? {
                    tmdb_id: tmdbData.tmdb_id,
                    director: tmdbData.director || null,
                    cast: tmdbData.cast || null,
                    synopsis: tmdbData.synopsis || null,
                    rating: tmdbData.rating || null,
                    details_source: "TMDB",
                  }
                : {}),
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
            console.error(`❌ Failed to auto-create cinema "${locationName}":`, createErr?.message);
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

            const { error: sError } = await supabase.from("showtimes").upsert(
              {
                movie_id: movieRecord.id,
                cinema_id: cinemaMatch.id,
                start_time: `${showDateIso}T${time24}`,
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
    }

    return res.status(200).json({
      success: true,
      message: `Sync Completed. Processed ${totalMoviesProcessed} movies across ${targetDates.length} days.`,
    });
  } catch (error) {
    console.error("💥 Critical Scraper Error:", error.message);
    await sendAlert(`Critical error in ranjana.js: ${error.message}`);
    return res.status(500).json({ success: false, error: error.message });
  }
}
