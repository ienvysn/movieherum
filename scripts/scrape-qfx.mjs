import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { fetchTMDBDetails } from "../lib/tmdb.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, "..", ".env.local"), quiet: true });
dotenv.config({ path: path.join(__dirname, "..", ".env"), quiet: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.error("❌ Missing Supabase Environment Variables (NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY)");
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseAnonKey);

const QFX_WEB = "https://www.qfxcinemas.com";
const QFX_API = "https://web-api.qfxcinemas.com";
const CITY_ID = 29790; // Kathmandu
const DAYS_TO_SCRAPE = 4;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

function normalizeTitle(title) {
  if (!title) return "";
  return title
    .toLowerCase()
    .replace(/\(.*\)/g, "")
    .replace(/ - .*/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCinemaName(name) {
  return String(name || "")
    .replace(/qfx/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function dateOnly(value) {
  if (!value) return null;
  const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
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

function getTargetDates(days) {
  const dates = [];
  for (let i = 0; i < days; i++) {
    const d = new Date();
    d.setDate(d.getDate() + i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    dates.push(`${yyyy}-${mm}-${dd}`);
  }
  return dates;
}

async function readText(url) {
  const res = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "*/*" },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Request failed (${res.status}) for ${url}`);
  return res.text();
}

// QFX ships a public API token in its frontend bundle. Read it on every run so
// token rotations don't require a code change. An explicit env var wins.
async function getApiToken() {
  if (process.env.QFX_API_TOKEN) return process.env.QFX_API_TOKEN;

  const html = await readText(`${QFX_WEB}/`);
  const bundleMatch = html.match(/<script[^>]+src="([^"]+\.js)"/i);
  if (!bundleMatch) throw new Error("Could not find the QFX frontend bundle");

  const bundleUrl = new URL(bundleMatch[1], QFX_WEB).toString();
  const bundle = await readText(bundleUrl);
  const tokenMatch = bundle.match(/TOKEN\s*=\s*["'](eyJ[A-Za-z0-9_.-]+)["']/);
  if (!tokenMatch) throw new Error("Could not extract the QFX API token");

  return tokenMatch[1];
}

async function apiGet(urlPath, token) {
  const res = await fetch(`${QFX_API}${urlPath}`, {
    headers: {
      accept: "application/json",
      authorization: token,
      origin: QFX_WEB,
      referer: `${QFX_WEB}/`,
      "user-agent": USER_AGENT,
    },
    signal: AbortSignal.timeout(60000),
  });

  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`QFX API returned non-JSON (${res.status}): ${text.slice(0, 120)}`);
  }
  if (!res.ok || data?.status === false) {
    throw new Error(`QFX API error (${res.status}): ${data?.message || "unknown error"}`);
  }
  return data;
}

async function fetchMovieList(token, startDate) {
  const params = new URLSearchParams({ city_id: String(CITY_ID), start_date: startDate });
  const data = await apiGet(`/api/v3/external/available-movie-shows/?${params}`, token);
  const movies = Array.isArray(data?.Records) ? data.Records : [];
  return { movies, dates: Array.isArray(data?.Dates) ? data.Dates : [] };
}

function parseStartTime(show, fallbackDate) {
  const date = dateOnly(show?.ss_start_date || show?.ss_start_actual_date || fallbackDate);
  const match = String(show?.ss_start_show_time || show?.showTime || "")
    .trim()
    .match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!date || !match) return null;
  return `${date}T${String(match[1]).padStart(2, "0")}:${match[2]}:00`;
}

function getPrice(show) {
  const pricing = Array.isArray(show?.schedulePricing) ? show.schedulePricing : [];
  const prices = pricing
    .map((p) => Number(p?.rc_total_amount))
    .filter((p) => Number.isFinite(p) && p > 0);
  return prices.length > 0 ? Math.min(...prices) : null;
}

function getBookingUrl(movieId, show) {
  const parts = [show?.ss_id, show?.screen_id, show?.md_id, movieId].filter(
    (part) => part !== null && part !== undefined && part !== ""
  );
  if (parts.length === 4) {
    return `${QFX_WEB}/now-showing-single-show-booking/${parts.join("/")}`;
  }
  return `${QFX_WEB}/now-showing-booking/${movieId}/${show?.content_lang_id || 1}`;
}

function extractShowtimes(movie, targetDates) {
  const result = [];
  for (const screen of Array.isArray(movie?.screens) ? movie.screens : []) {
    const apiCineName = String(screen?.cinema_name || "").trim();
    if (!apiCineName) continue;

    for (const dateGroup of Array.isArray(screen?.shows) ? screen.shows : []) {
      const date = dateOnly(dateGroup?.date);
      if (!date || !targetDates.includes(date)) continue;

      for (const show of Array.isArray(dateGroup?.shows) ? dateGroup.shows : []) {
        if (show?.isInPast === true) continue;
        const startTime = parseStartTime(show, date);
        if (!startTime) continue;

        result.push({
          apiCineName,
          startTime,
          price: getPrice(show),
          bookingUrl: getBookingUrl(movie.movie_id, show),
        });
      }
    }
  }
  return result;
}

function getQfxMetadata(movie) {
  const content = Array.isArray(movie?.movie_content)
    ? movie.movie_content.find((c) => c?.content_lang_id === 1) || movie.movie_content[0] || {}
    : {};

  const genres = Array.isArray(movie?.genres)
    ? movie.genres.map((g) => g?.g_name).filter(Boolean).join(", ")
    : "";

  const cast = Array.isArray(movie?.cast_crew)
    ? movie.cast_crew.map((c) => c?.cast_name).filter(Boolean).join(", ")
    : "";

  return {
    poster_url: content.artwork || movie?.original_artwork || null,
    synopsis: content.mc_plot || content.mc_plot_short || movie?.synopsis || null,
    duration: formatDuration(movie?.runtime ?? movie?.mrrdr_runtime),
    genre: genres || null,
    cast: cast || null,
    // QFX "rating" is a certificate (PG/U/Adult), while DB rating is numeric.
    release_date: dateOnly(movie?.mrrdr_release_date || movie?.original_release_date),
  };
}

async function scrapeQFX() {
  console.log("🚀 Starting QFX Scrape (v3 API)...");
  const targetDates = getTargetDates(DAYS_TO_SCRAPE);

  const stats = {
    moviesFound: 0,
    moviesUpserted: 0,
    moviesSkipped: 0,
    showtimesUpserted: 0,
    showtimeErrors: 0,
    cinemasCreated: 0,
  };

  let fatalError = null;

  try {
    console.log("🔑 Resolving QFX API token...");
    const token = await getApiToken();
    console.log(`✅ Using QFX API token (${token.slice(0, 16)}...)`);

    console.log("📡 Fetching movie list and showtimes via QFX v3 API...");
    const { movies, dates } = await fetchMovieList(token, targetDates[0]);
    if (movies.length === 0) {
      throw new Error("No movies returned from QFX v3 API (API change or upstream outage).");
    }
    console.log(`🎬 Found ${movies.length} movies. API dates: ${dates.slice(0, 5).join(", ")}...`);

    // Dedupe by movie_id
    const uniqueMovies = Array.from(new Map(movies.map((m) => [m.movie_id, m])).values());
    stats.moviesFound = uniqueMovies.length;
    console.log(`🎬 Unique movies: ${uniqueMovies.length}`);

    // Pre-load cinemas
    const { data: allCinemas, error: cineError } = await supabase
      .from("cinemas")
      .select("id, mall_name, chain_name, location_url");
    if (cineError || !allCinemas) {
      throw new Error(`Could not load cinemas from DB: ${cineError?.message}`);
    }

    console.log(`📅 Dates: ${targetDates.join(", ")}`);

    for (const movie of uniqueMovies) {
      const rawTitle =
        movie.original_movie_title ||
        movie.movie_content?.[0]?.mc_title ||
        movie.movie_title ||
        movie.title ||
        "";
      const cleanTitle = normalizeTitle(rawTitle);
      if (!cleanTitle) {
        console.log("⏩ Skipping movie with empty title.");
        stats.moviesSkipped++;
        continue;
      }

      try {
        console.log(`\n🔍 Processing: ${rawTitle} -> ${cleanTitle} (id: ${movie.movie_id})`);

        const showtimes = extractShowtimes(movie, targetDates);
        console.log(`   🕒 ${showtimes.length} showtimes in the target date range`);

        // TMDB metadata (best-effort). QFX fields fill any gaps.
        let tmdbData = null;
        try {
          tmdbData = await fetchTMDBDetails(cleanTitle);
          if (tmdbData) console.log("   ✅ TMDB metadata found");
          else console.log("   ℹ️  No TMDB metadata; using QFX fields only.");
        } catch (e) {
          console.log(`   ⚠️  TMDB lookup failed: ${e.message}`);
        }

        // Preserve existing non-empty metadata.
        const { data: existingMovie } = await supabase
          .from("movies")
          .select("poster_url, synopsis, duration, genre, director, cast, rating, release_date, tmdb_id")
          .eq("title", cleanTitle)
          .maybeSingle();

        const qfxData = getQfxMetadata(movie);
        const merged = {
          poster_url: tmdbData?.poster_url || qfxData.poster_url || existingMovie?.poster_url || null,
          synopsis: tmdbData?.synopsis || qfxData.synopsis || existingMovie?.synopsis || null,
          duration: tmdbData?.duration || qfxData.duration || existingMovie?.duration || null,
          genre: tmdbData?.genre || qfxData.genre || existingMovie?.genre || null,
          director: tmdbData?.director || existingMovie?.director || null,
          cast: tmdbData?.cast || qfxData.cast || existingMovie?.cast || null,
          rating: tmdbData?.rating ?? existingMovie?.rating ?? null,
          release_date: tmdbData?.release_date || qfxData.release_date || existingMovie?.release_date || null,
          tmdb_id: tmdbData?.tmdb_id ?? (existingMovie?.tmdb_id ?? null),
        };

        const { data: movieRecord, error: mError } = await supabase
          .from("movies")
          .upsert({ title: cleanTitle, ...merged }, { onConflict: "title" })
          .select()
          .single();

        if (mError || !movieRecord) {
          console.error(`   ❌ Movie upsert failed for ${cleanTitle}: ${mError?.message}`);
          stats.moviesSkipped++;
          continue;
        }
        stats.moviesUpserted++;

        for (const show of showtimes) {
          try {
            const cleanApiName = normalizeCinemaName(show.apiCineName);
            let cinemaMatch = allCinemas.find((c) => {
              const dbName = normalizeCinemaName(c.mall_name);
              return dbName && (dbName === cleanApiName || dbName.includes(cleanApiName) || cleanApiName.includes(dbName));
            });

            if (!cinemaMatch) {
              console.log(`   ✨ Creating missing cinema: ${show.apiCineName}`);
              const { data: newCine, error: cErr } = await supabase
                .from("cinemas")
                .insert({ mall_name: show.apiCineName, chain_name: "QFX" })
                .select()
                .single();
              if (cErr || !newCine) {
                console.log(`   ⚠️  Could not create cinema ${show.apiCineName}: ${cErr?.message}`);
                continue;
              }
              cinemaMatch = newCine;
              allCinemas.push(newCine);
              stats.cinemasCreated++;
            }

            const { error: sError } = await supabase.from("showtimes").upsert(
              {
                movie_id: movieRecord.id,
                cinema_id: cinemaMatch.id,
                start_time: show.startTime,
                price: show.price,
                booking_url: show.bookingUrl,
              },
              { onConflict: "movie_id, cinema_id, start_time" }
            );

            if (sError) {
              console.error(`   ❌ Showtime upsert error: ${sError.message}`);
              stats.showtimeErrors++;
            } else {
              stats.showtimesUpserted++;
            }
          } catch (recErr) {
            console.error(`   ⚠️  Showtime error: ${recErr.message}`);
            stats.showtimeErrors++;
          }
        }
      } catch (movieErr) {
        console.error(`❌ Error processing ${cleanTitle}: ${movieErr.message}`);
        stats.moviesSkipped++;
      }
    }
  } catch (err) {
    fatalError = err;
    console.error("💥 Fatal QFX scrape error:", err.message);
  }

  console.log("\n📊 QFX Scrape summary:");
  console.log(`   movies found:      ${stats.moviesFound}`);
  console.log(`   movies upserted:   ${stats.moviesUpserted}`);
  console.log(`   movies skipped:    ${stats.moviesSkipped}`);
  console.log(`   cinemas created:   ${stats.cinemasCreated}`);
  console.log(`   showtimes upserted:${stats.showtimesUpserted}`);
  console.log(`   showtime errors:   ${stats.showtimeErrors}`);

  if (fatalError) {
    process.exit(1);
  }

  // If we found movies but upserted nothing, treat as failure (likely parsing/API issue).
  if (stats.moviesFound > 0 && stats.moviesUpserted === 0) {
    console.error("❌ Movies were found but none were upserted. Failing.");
    process.exit(1);
  }

  console.log("✅ QFX scrape finished.");
}

scrapeQFX().catch((e) => {
  console.error("💥 Unhandled error:", e);
  process.exit(1);
});
