import { chromium } from "playwright-extra";
import stealth from "puppeteer-extra-plugin-stealth";
import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { fetchTMDBDetails } from "../lib/tmdb.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, "..", ".env.local") });
dotenv.config({ path: path.join(__dirname, "..", ".env") });

chromium.use(stealth());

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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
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

async function selectKathmandu(page) {
  try {
    const kathmanduBtn = page.locator("button.tile", { hasText: /Kathmandu/i });
    await kathmanduBtn.waitFor({ timeout: 8000 });
    if (await kathmanduBtn.isVisible()) {
      console.log("🏙️  Selecting city: Kathmandu...");
      await kathmanduBtn.click();
      await page.waitForTimeout(1500);
    }
  } catch {
    // Modal may not appear; that's fine.
  }
}

async function captureAuthToken(page, timeoutMs = 20000) {
  let token = null;
  const handler = (req) => {
    try {
      const h = req.headers();
      if (h["authorization"] && req.url().includes("qfxcinemas.com")) {
        token = h["authorization"];
      }
    } catch {}
  };
  page.on("request", handler);
  const start = Date.now();
  while (!token && Date.now() - start < timeoutMs) {
    await sleep(500);
  }
  page.off("request", handler);
  return token;
}

async function apiGet(page, urlPath, token) {
  // Fetch INSIDE the browser page so requests use Chromium's TLS fingerprint and
  // Cloudflare clearance — Node-level requests get CF-blocked even with cookies.
  const result = await page.evaluate(
    async ({ fullUrl, token }) => {
      try {
        const headers = { accept: "application/json" };
        if (token) headers["authorization"] = token;
        const res = await fetch(fullUrl, { method: "GET", headers });
        const status = res.status;
        const text = await res.text();
        let data = null;
        try {
          data = JSON.parse(text);
        } catch {
          return { ok: false, status, error: `Non-JSON response: ${text.slice(0, 120)}` };
        }
        if (!res.ok) return { ok: false, status, error: data };
        return { ok: true, status, data };
      } catch (e) {
        return { ok: false, status: 0, error: e.message };
      }
    },
    { fullUrl: `${QFX_API}${urlPath}`, token }
  );
  return result;
}

async function apiPost(page, urlPath, token, payload) {
  const result = await page.evaluate(
    async ({ fullUrl, token, payload }) => {
      try {
        const headers = { accept: "application/json", "content-type": "application/json" };
        if (token) headers["authorization"] = token;
        const res = await fetch(fullUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        const status = res.status;
        const text = await res.text();
        let data = null;
        try {
          data = JSON.parse(text);
        } catch {
          return { ok: false, status, error: `Non-JSON response: ${text.slice(0, 120)}` };
        }
        if (!res.ok) return { ok: false, status, error: data };
        return { ok: true, status, data };
      } catch (e) {
        return { ok: false, status: 0, error: e.message };
      }
    },
    { fullUrl: `${QFX_API}${urlPath}`, token, payload }
  );
  return result;
}

async function fetchMovieList(page, token) {
  // Try admin quick-book-list first, then external quick-book.
  const r1 = await apiGet(page, "/api/cinema/admin/quick-book-list", token);
  if (r1.ok) {
    const movies = r1.data?.movies || r1.data?.data || [];
    if (Array.isArray(movies) && movies.length > 0) return { movies, source: "admin/quick-book-list" };
  } else {
    console.log(`⚠️  quick-book-list failed (${r1.status}). Trying external/quick-book...`);
  }

  const r2 = await apiPost(page, "/api/external/quick-book", token, {});
  if (r2.ok) {
    const movies = r2.data?.movies || r2.data?.data || [];
    if (Array.isArray(movies) && movies.length > 0) return { movies, source: "external/quick-book" };
  } else {
    console.log(`⚠️  external/quick-book failed (${r2.status}).`);
  }

  return { movies: [], source: null };
}

function extractRecords(detailData) {
  if (!detailData) return [];
  if (Array.isArray(detailData?.Records)) return detailData.Records;
  if (Array.isArray(detailData?.Records?.data)) return detailData.Records.data;
  if (Array.isArray(detailData?.data)) return detailData.data;
  return [];
}

function parseStartTime(record, fallbackDate) {
  // Expected: ss_start_date = "YYYY-MM-DD", ss_start_show_time = "HH:MM" (or HH:MM:SS)
  const date = record.ss_start_date || fallbackDate;
  let time = record.ss_start_show_time || record.showTime || null;
  if (!date || !time) return null;
  time = String(time).trim();
  // Normalize to HH:MM:SS
  if (/^\d{2}:\d{2}$/.test(time)) time = `${time}:00`;
  if (!/^\d{2}:\d{2}:\d{2}$/.test(time)) return null;
  return `${date}T${time}`;
}

async function scrapeQFX() {
  console.log("🚀 Starting QFX Scrape (Playwright, browser-context)...");
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
  // channel: "chromium" uses full Chromium (installed by `playwright install chromium`)
  // instead of chrome-headless-shell, which is not installed in all environments.
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : { channel: "chromium" }),
  });
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    locale: "en-US",
  });
  const page = await context.newPage();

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
    console.log("🌐 Opening QFX site to establish session...");
    // Start listening for token before navigation.
    const tokenPromise = captureAuthToken(page, 25000);

    await page.goto(QFX_WEB, { waitUntil: "domcontentloaded", timeout: 60000 });
    await selectKathmandu(page);

    // Give the SPA a moment to fire its API calls.
    let authToken = await tokenPromise;
    if (!authToken) {
      // One more short wait in case modal interaction delayed calls.
      authToken = await captureAuthToken(page, 8000);
    }

    if (!authToken) {
      console.warn("⚠️  No auth token captured from browser traffic. Will attempt requests without it (may fail).");
    } else {
      console.log(`✅ Captured auth token (${authToken.slice(0, 16)}...)`);
    }

    console.log("📡 Fetching movie list via browser context...");
    const { movies, source } = await fetchMovieList(page, authToken);
    if (!movies || movies.length === 0) {
      throw new Error("No movies returned from QFX API (Cloudflare block or API change).");
    }
    console.log(`🎬 Found ${movies.length} movies (source: ${source}).`);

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

    const targetDates = getTargetDates(DAYS_TO_SCRAPE);
    console.log(`📅 Dates: ${targetDates.join(", ")}`);

    for (const movie of uniqueMovies) {
      const rawTitle = movie.movie_title || movie.title || "";
      const cleanTitle = normalizeTitle(rawTitle);
      if (!cleanTitle) {
        console.log("⏩ Skipping movie with empty title.");
        stats.moviesSkipped++;
        continue;
      }

      try {
        console.log(`\n🔍 Processing: ${rawTitle} -> ${cleanTitle} (id: ${movie.movie_id})`);

        // TMDB metadata (best-effort). No per-movie QFX page scrape (fragile).
        let tmdbData = null;
        try {
          tmdbData = await fetchTMDBDetails(cleanTitle);
          if (tmdbData) console.log(`   ✅ TMDB metadata found (${tmdbData.details_source || "TMDB"})`);
          else console.log("   ℹ️  No TMDB metadata; using QFX fields only.");
        } catch (e) {
          console.log(`   ⚠️  TMDB lookup failed: ${e.message}`);
        }

        // Preserve existing non-empty metadata.
        const { data: existingMovie } = await supabase
          .from("movies")
          .select("poster_url, synopsis, duration, genre, director, cast, rating, release_date, tmdb_id, details_source")
          .eq("title", cleanTitle)
          .maybeSingle();

        const posterFromQfx =
          movie.MovieContent?.[0]?.artwork ||
          movie.poster_url ||
          movie.thumbnail ||
          null;
        const synopsisFromQfx = movie.MovieContent?.[0]?.mc_plot || movie.synopsis || null;

        const merged = {
          poster_url: posterFromQfx || tmdbData?.poster_url || existingMovie?.poster_url || null,
          synopsis: tmdbData?.synopsis || synopsisFromQfx || existingMovie?.synopsis || null,
          duration: tmdbData?.duration || existingMovie?.duration || null,
          genre: tmdbData?.genre || existingMovie?.genre || null,
          director: tmdbData?.director || existingMovie?.director || null,
          cast: tmdbData?.cast || existingMovie?.cast || null,
          rating: tmdbData?.rating ?? existingMovie?.rating ?? null,
          release_date: tmdbData?.release_date || existingMovie?.release_date || null,
          tmdb_id: tmdbData?.tmdb_id ?? (existingMovie?.tmdb_id ?? null),
          details_source: tmdbData?.details_source || existingMovie?.details_source || null,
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

        // Showtimes per date
        for (const targetDate of targetDates) {
          try {
            const detail = await apiGet(
              page,
              `/api/cinema/admin/movie-confirmed-list/${movie.movie_id}?fromDate=${targetDate}&city_id=${CITY_ID}`,
              authToken
            );
            if (!detail.ok) {
              // Not fatal per-date; some movies may have no shows on a date.
              console.log(`   ⏭️  ${targetDate}: no detail (${detail.status})`);
              continue;
            }

            const records = extractRecords(detail.data);
            if (records.length === 0) continue;

            for (const record of records) {
              try {
                const apiCineName = (record.cine_name || record.cinema_name || "").trim();
                if (!apiCineName) continue;

                const cleanApiName = apiCineName.replace(/QFX/gi, "").trim().toLowerCase();
                let cinemaMatch = allCinemas.find((c) => {
                  const db = (c.mall_name || "").toLowerCase().trim();
                  return db.includes(cleanApiName) || cleanApiName.includes(db);
                });

                if (!cinemaMatch) {
                  console.log(`   ✨ Creating missing cinema: ${apiCineName}`);
                  const { data: newCine, error: cErr } = await supabase
                    .from("cinemas")
                    .insert({ mall_name: apiCineName, chain_name: "QFX" })
                    .select()
                    .single();
                  if (cErr || !newCine) {
                    console.log(`   ⚠️  Could not create cinema ${apiCineName}: ${cErr?.message}`);
                    continue;
                  }
                  cinemaMatch = newCine;
                  allCinemas.push(newCine);
                  stats.cinemasCreated++;
                }

                // Two possible shapes: record has ShowTimeArray/CinemaDateArray (old API route style)
                // OR record is a flat showtime row (script style with ss_start_show_time).
                if (Array.isArray(record.CinemaDateArray)) {
                  for (const dateObj of record.CinemaDateArray) {
                    const dateStr = dateObj.showDate || targetDate;
                    for (const st of dateObj.ShowTimeArray || []) {
                      const startTime = `${dateStr}T${st.showTime}`;
                      const bookingUrl = st.showId
                        ? `${QFX_WEB}/show-times?showId=${st.showId}`
                        : `${QFX_WEB}/now-showing-booking/${movie.movie_id}/1`;
                      const { error: sError } = await supabase.from("showtimes").upsert(
                        {
                          movie_id: movieRecord.id,
                          cinema_id: cinemaMatch.id,
                          start_time: startTime,
                          price: st.price ?? null,
                          booking_url: bookingUrl,
                        },
                        { onConflict: "movie_id, cinema_id, start_time" }
                      );
                      if (sError) {
                        console.error(`   ❌ Showtime upsert error: ${sError.message}`);
                        stats.showtimeErrors++;
                      } else {
                        stats.showtimesUpserted++;
                      }
                    }
                  }
                } else {
                  const startTime = parseStartTime(record, targetDate);
                  if (!startTime) continue;

                  const bookingUrl = record.showId
                    ? `${QFX_WEB}/show-times?showId=${record.showId}`
                    : `${QFX_WEB}/now-showing-booking/${movie.movie_id}/1`;

                  const { error: sError } = await supabase.from("showtimes").upsert(
                    {
                      movie_id: movieRecord.id,
                      cinema_id: cinemaMatch.id,
                      start_time: startTime,
                      price: record.price ?? null, // best-effort; no per-show seat-layout (fragile)
                      booking_url: bookingUrl,
                    },
                    { onConflict: "movie_id, cinema_id, start_time" }
                  );

                  if (sError) {
                    console.error(`   ❌ Showtime upsert error: ${sError.message}`);
                    stats.showtimeErrors++;
                  } else {
                    stats.showtimesUpserted++;
                  }
                }
              } catch (recErr) {
                console.error(`   ⚠️  Record error: ${recErr.message}`);
                stats.showtimeErrors++;
              }
            }
          } catch (dateErr) {
            console.log(`   ⚠️  ${targetDate} fetch error: ${dateErr.message}`);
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
  } finally {
    await browser.close();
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
