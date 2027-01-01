import { addNepalDays, getNepalDateKey } from "./nepalTime.js";

export function getTargetDates(days = 4) {
  const today = getNepalDateKey();
  return Array.from({ length: days }, (_, i) => addNepalDays(today, i));
}

// "2027-01-31" -> "01-31-2027"
export function toMonthFirst(isoDate) {
  const [yyyy, mm, dd] = isoDate.split("-");
  return `${mm}-${dd}-${yyyy}`;
}

export function withoutEmpty(fields) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null && value !== undefined && value !== "")
  );
}

const showKey = (row) => `${row.movie_id}|${row.cinema_id}|${row.start_time.slice(0, 19)}`;

export function findStaleShows(dbRows, listedRows, coveredDates) {
  const listed = new Set(listedRows.map(showKey));
  return dbRows.filter(
    (row) => coveredDates.has(row.start_time.slice(0, 10)) && !listed.has(showKey(row))
  );
}

/**
 * Tracks one chain's scrape: saves rows, removes shows the source no longer
 * lists, and reports failure when anything broke or nothing was found.
 */
export function createScrapeRun(supabase, chain) {
  const movies = new Map();
  const listedRows = [];
  const coveredDates = new Set();
  const failures = [];

  const fail = (message) => {
    console.error(`❌ ${chain}: ${message}`);
    failures.push(message);
  };

  return {
    fail,

    // Call only for dates the source answered with real shows.
    markCovered(isoDate) {
      coveredDates.add(isoDate);
    },

    // Fills empty columns only, so one chain never wipes another's (or TMDB's) details.
    async saveMovie({ title, ...details }) {
      if (movies.has(title)) return movies.get(title);

      const { data: existing, error: readError } = await supabase
        .from("movies")
        .select("*")
        .eq("title", title)
        .maybeSingle();
      if (readError) {
        fail(`could not read movie "${title}": ${readError.message}`);
        return null;
      }

      const missing = Object.fromEntries(
        Object.entries(withoutEmpty(details)).filter(([column]) => !existing?.[column])
      );
      let record = existing;
      if (!existing || Object.keys(missing).length > 0) {
        const { data, error } = await supabase
          .from("movies")
          .upsert({ title, ...missing }, { onConflict: "title" })
          .select()
          .single();
        if (error) {
          fail(`could not save movie "${title}": ${error.message}`);
          return null;
        }
        record = data;
      }
      movies.set(title, record);
      return record;
    },

    async saveShow(row) {
      listedRows.push(row);
      const { error } = await supabase
        .from("showtimes")
        .upsert(
          { ...row, updated_at: new Date().toISOString() },
          { onConflict: "movie_id, cinema_id, start_time" }
        );
      if (error) fail(`could not save show ${row.start_time}: ${error.message}`);
    },

    async finish() {
      if (listedRows.length === 0) fail("no shows found");

      // A partial scrape cannot tell a cancelled show from a missed one.
      let removed = 0;
      if (failures.length === 0) {
        const { data, error } = await supabase
          .from("showtimes")
          .select("id, movie_id, cinema_id, start_time")
          .in("cinema_id", [...new Set(listedRows.map((row) => row.cinema_id))])
          .gte("start_time", getNepalDateKey());
        if (error) {
          fail(`could not read saved shows: ${error.message}`);
        } else {
          const staleIds = findStaleShows(data, listedRows, coveredDates).map((row) => row.id);
          for (let i = 0; i < staleIds.length; i += 100) {
            const { error: deleteError } = await supabase
              .from("showtimes")
              .delete()
              .in("id", staleIds.slice(i, i + 100));
            if (deleteError) fail(`could not remove old shows: ${deleteError.message}`);
          }
          removed = staleIds.length;
        }
      }

      const success = failures.length === 0;
      const summary = `${chain}: ${listedRows.length} shows listed, ${removed} removed, ${failures.length} failures`;
      console.log(`${success ? "✅" : "❌"} ${summary}`);
      return {
        success,
        message: summary,
        ...(success ? {} : { failures: failures.slice(0, 5) }),
      };
    },
  };
}
