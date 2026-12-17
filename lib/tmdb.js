const TMDB_BASE_URL = 'https://api.themoviedb.org/3';

function getTMDBAuth() {
  const key = process.env.TMDB_API_KEY?.trim();
  if (!key) return null;
  // TMDB v4 Read Access Token is a long JWT-like string; v3 keys are shorter.
  // Support both: v4 via Bearer header, v3 via api_key query param.
  const isV4Token = key.length > 60 || key.startsWith('eyJ');
  return isV4Token ? { type: 'bearer', key } : { type: 'v3', key };
}

async function tmdbFetch(pathname) {
  const auth = getTMDBAuth();
  if (!auth) return null;

  const url = new URL(`${TMDB_BASE_URL}${pathname}`);
  const headers = { accept: 'application/json' };

  if (auth.type === 'bearer') {
    headers.Authorization = `Bearer ${auth.key}`;
  } else {
    url.searchParams.set('api_key', auth.key);
  }

  const res = await fetch(url.toString(), { headers });
  return res;
}

/**
 * Searches TMDB for a movie by title and fetches detailed info including credits
 * @param {string} title - The normalized movie title to search
 * @returns {Object|null} - Formatted movie details or null if not found
 */
export async function fetchTMDBDetails(title) {
  const auth = getTMDBAuth();
  if (!auth) {
    console.warn('⚠️ Missing TMDB_API_KEY environment variable. Cannot fetch details.');
    return null;
  }

  try {
    // 1. Search for the movie by title
    const searchRes = await tmdbFetch(`/search/movie?query=${encodeURIComponent(title)}&language=en-US&page=1`);
    if (!searchRes) return null;

    if (!searchRes.ok) throw new Error(`TMDB Search failed: ${searchRes.status}`);

    const searchData = await searchRes.json();

    if (!searchData.results || searchData.results.length === 0) {
      console.log(`ℹ️ TMDB: No results found for "${title}"`);
      return null;
    }

    // Take the most relevant match
    const movieId = searchData.results[0].id;

    // 2. Fetch full details using the TMDB ID, appending credits
    const detailsRes = await tmdbFetch(`/movie/${movieId}?append_to_response=credits&language=en-US`);
    if (!detailsRes) return null;

    if (!detailsRes.ok) throw new Error(`TMDB Details failed: ${detailsRes.status}`);

    const movieData = await detailsRes.json();

    // Extract desired fields exactly as needed for the UI
    const duration = movieData.runtime ? formatRuntime(movieData.runtime) : null;
    const release_date = movieData.release_date || null;
    const synopsis = movieData.overview || null;

    // Extract Director
    let director = null;
    if (movieData.credits && movieData.credits.crew) {
      const directorObj = movieData.credits.crew.find(member => member.job === 'Director');
      if (directorObj) director = directorObj.name;
    }

    // Extract Top 3 Cast Members
    let cast = null;
    if (movieData.credits && movieData.credits.cast) {
      const topCast = movieData.credits.cast.slice(0, 3).map(actor => actor.name);
      if (topCast.length > 0) cast = topCast.join(', ');
    }

    // Extract genres
    let genre = null;
    if (movieData.genres && movieData.genres.length > 0) {
      genre = movieData.genres.map(g => g.name).join(', ');
    }

    const rating = movieData.vote_average ? Number(movieData.vote_average.toFixed(1)) : null;

    return {
      tmdb_id: movieId,
      poster_url: movieData.poster_path
        ? `https://image.tmdb.org/t/p/w500${movieData.poster_path}`
        : null,
      duration,
      release_date,
      synopsis,
      genre,
      director,
      cast,
      rating,
      details_source: 'TMDB'
    };

  } catch (error) {
    console.error(`❌ Error fetching TMDB details for "${title}":`, error.message);
    return null;
  }
}

/**
 * Helper to convert integer minutes into "Xh YYmin" format
 */
function formatRuntime(minutes) {
  if (!minutes || isNaN(minutes)) return null;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;

  if (hours > 0 && mins > 0) {
    return `${hours}h ${mins}min`;
  } else if (hours > 0) {
    return `${hours}h`;
  } else {
    return `${mins}min`;
  }
}
