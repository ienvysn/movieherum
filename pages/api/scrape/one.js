import { sendAlert } from "../../../lib/utils/alert";
import { supabase } from "../../../lib/supabaseAdmin";
import { normalizeTitle } from "../../../lib/utils/normalize";
import { createScrapeRun, getTargetDates } from "../../../lib/utils/scrape";

export const dynamic = "force-dynamic";

export default async function handler(req, res) {
  const authHeader = req.headers.authorization;
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  try {
    console.log("🚀 Starting One Cinemas Scrape...");

    const targetDates = getTargetDates();
    const run = createScrapeRun(supabase, "One Cinemas");

    const { data: allCinemas, error: cineError } = await supabase
      .from("cinemas")
      .select("id, mall_name, chain_name, location_url");

    if (cineError || !allCinemas) {
      throw new Error(`Could not load cinemas from DB: ${cineError?.message}`);
    }

    for (const showDate of targetDates) {
      console.log(`\n📅 Scraping One Cinemas for date: ${showDate}`);

      const payload = {
        ShowDate: showDate,
        locationID: 0,
        screens: ""
      };

      const fetchRes = await fetch("https://onecinemas.com.np/nowshowing/GetNowShowingDate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          Referer: "https://onecinemas.com.np/",
          Origin: "https://onecinemas.com.np",
        },
        body: JSON.stringify(payload)
      });

      if (!fetchRes.ok) {
          run.fail(`schedule for ${showDate} returned ${fetchRes.status}`);
          continue;
      }

      const data = await fetchRes.json();
      if (!data || data.length === 0) {
         console.log(`No movies found for ${showDate}. Skipping.`);
         continue;
      }

      console.log(`🎬 Picked up ${data.length} items from One Cinemas.`);

      run.markCovered(showDate);

      for (const movie of data) {
        const cleanTitle = normalizeTitle(movie.Movie);
        if (!cleanTitle) {
          console.log("⏩ Skipping One Cinemas movie with empty title:", movie?.Movie);
          continue;
        }

        const movieRecord = await run.saveMovie({
              title: cleanTitle,
              poster_url: movie.PostImage
                ? movie.PostImage.startsWith("http")
                  ? movie.PostImage
                  : `https://onecinemas.com.np/images/cinema/movies/poster/${movie.PostImage}`
                : null,
              genre: movie.MovieGenre || null,
            });

        if (!movieRecord) continue;

        try {
          const detailPayload = new URLSearchParams();
          detailPayload.append('ShowDate', showDate);
          detailPayload.append('MovieID', movie.MovieID);

          const showtimesRes = await fetch("https://onecinemas.com.np/moviedetail/GetMovieDetailList", {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
              Referer: "https://onecinemas.com.np/show-timings",
              Origin: "https://onecinemas.com.np",
            },
            body: detailPayload.toString()
          });

          if (!showtimesRes.ok) {
             run.fail(`showtimes for ${cleanTitle} returned ${showtimesRes.status}`);
          } else {
             const showtimesData = await showtimesRes.json();
             const screenList = showtimesData.ScreenList || [];

             for (const screen of screenList) {
                const locationName = screen.LocationName;

                const cleanApiName = locationName.toLowerCase().trim();

                let cinemaMatch = allCinemas.find((dbCine) => {
                  const dbNameClean = dbCine.mall_name?.toLowerCase().trim() || "";
                  return cleanApiName.includes(dbNameClean) || dbNameClean.includes(cleanApiName);
                });

                if (!cinemaMatch) {
                   console.log(`✨ Creating missing One Cinema in DB: "${locationName}"`);
                   const { data: newCinema, error: createErr } = await supabase
                     .from("cinemas")
                     .insert({
                       mall_name: locationName,
                       chain_name: "One Cinemas",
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

                for(const show of screen.Shows) {
                   const timeStr = show.StartTime;
                   const [time, modifier] = timeStr.split(' ');
                   let [hours, minutes] = time.split(':');
                   if (hours === '12') { hours = '00'; }
                   if (modifier === 'PM') { hours = parseInt(hours, 10) + 12; }

                   const formattedStartTime = `${showDate}T${hours.toString().padStart(2, '0')}:${minutes}:00`;

                   const showDateObj = new Date(showDate);
                   const dayOfWeek = showDateObj.getDay();
                   const hourInt = parseInt(hours, 10);

                   let ticketPrice = null;
                   const isMorning = hourInt < 11;

                   const locNameLower = locationName.toLowerCase();
                   const isPremiumScreen = show.ScreenName && show.ScreenName.toLowerCase().includes("premium");

                   if (locNameLower.includes("kalimati")) {
                      const kalimatiMorning = [300, 250, 250, 250, 300, 300, 300];
                      const kalimatiAfternoon = [500, 250, 350, 350, 350, 500, 500];

                      ticketPrice = isMorning ? kalimatiMorning[dayOfWeek] : kalimatiAfternoon[dayOfWeek];
                   } else if (locNameLower.includes("eyeplex")) {
                      if (isPremiumScreen) {
                          const epPremiumMorning = [400, 400, 400, 400, 400, 400, 400];
                          const epPremiumAfternoon = [750, 700, 400, 400, 700, 750, 750];
                          ticketPrice = isMorning ? epPremiumMorning[dayOfWeek] : epPremiumAfternoon[dayOfWeek];
                      } else {
                          const epAudiMorning = [250, 250, 250, 250, 250, 250, 250];
                          const epAudiAfternoon = [475, 400, 250, 250, 400, 475, 475];
                          ticketPrice = isMorning ? epAudiMorning[dayOfWeek] : epAudiAfternoon[dayOfWeek];
                      }
                   }

                   if (ticketPrice !== null && showtimesData.MovieInfo?.RollQuality === "3D") {
                      ticketPrice += 50;
                   }

                   await run.saveShow({
                        movie_id: movieRecord.id,
                        cinema_id: cinemaMatch.id,
                        start_time: formattedStartTime,
                        price: ticketPrice,
                        booking_url: `https://onecinemas.com.np/showdetail/${show.ShowID}`,
                      });
                }
             }
          }
        } catch (err) {
           run.fail(`showtimes for ${cleanTitle}: ${err.message}`);
        }
      } // end movie loop
    } // end date loop

    const result = await run.finish();
    return res.status(result.success ? 200 : 500).json(result);

  } catch (error) {
    console.error("💥 Critical Scraper Error:", error.message);
    await sendAlert(`Critical error in one.js: ${error.message}`);
    return res.status(500).json({ success: false, error: error.message });
  }
}
