import { useState, useMemo, useEffect } from 'react';
import { supabase } from '../lib/supabase';
import MovieCard from '../components/MovieCard';
import { Search } from 'lucide-react';
import { addNepalDays, formatNepalDate, getNepalDateKey } from '../lib/utils/nepalTime';


// Showtimes are nested per movie because Supabase caps a plain query at 1000 rows.
async function fetchMovies() {
  const { data, error } = await supabase
    .from('movies')
    .select('*, showtimes(cinema_id, price, start_time)')
    .gte('showtimes.start_time', getNepalDateKey())
    .order('created_at', { ascending: false });
  if (error) throw error;

  return data.map(({ showtimes, ...movie }) => {
    const prices = showtimes.map(st => st.price).filter(price => price !== null);
    return {
      ...movie,
      cinemaCount: new Set(showtimes.map(st => st.cinema_id)).size,
      minPrice: prices.length > 0 ? Math.min(...prices) : null,
      availableDates: [...new Set(showtimes.map(st => st.start_time.split('T')[0]))],
    };
  });
}

export async function getStaticProps() {
  try {
    return { props: { initialMovies: await fetchMovies() }, revalidate: 60 };
  } catch (error) {
    console.error('Error fetching movies:', error);
    return { props: { initialMovies: [] }, revalidate: 60 };
  }
}

export default function Home({ initialMovies }) {
  const [movies, setMovies] = useState(initialMovies);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Refresh on the client to avoid stale SSG data
  useEffect(() => {
    fetchMovies()
      .then(setMovies)
      .catch(error => console.error('Error refreshing movies:', error));
  }, []);

  const filterDates = useMemo(() => {
    const today = getNepalDateKey();
    return [0, 1, 2, 3].map(offset => addNepalDays(today, offset));
  }, []);

  const [selectedDate, setSelectedDate] = useState(filterDates[0]);

  const filteredMovies = useMemo(() => {
    const results = movies.filter(movie => {
      const matchesSearch = movie.title.toLowerCase().includes(searchQuery.toLowerCase());
      if (!matchesSearch) return false;

      // Ensure movie is available on selected date
      return movie.availableDates && movie.availableDates.includes(selectedDate);
    });

    return results;
  }, [movies, searchQuery, selectedDate]);

  return (
    <div className="container animate-fade-in">

      <section className="hero-section">
        <h1 className="hero-title">Now Showing</h1>
        <p className="hero-subtitle text-muted">Find the perfect showtime across all leading cinemas.</p>

        <div className="filters-container mt-6">
          <div className="search-wrapper">
            <input
              type="text"
              className="search-input"
              placeholder="Search for movies..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />

          </div>

          <div className="date-filters mt-4 flex gap-3 overflow-x-auto pb-2">
            {filterDates.map(date => {
              const isActive = selectedDate === date;
              return (
                <button
                  key={date}
                  className={`chip date-chip ${isActive ? 'active' : ''}`}
                  onClick={() => setSelectedDate(date)}
                >
                  {formatNepalDate(date, { month: 'short', day: 'numeric' })},{' '}
                  {formatNepalDate(date, { weekday: 'short' })}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="grid-section mt-8">
        {loading ? (
          <div className="movie-grid">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <div key={n} className="skeleton-card" />
            ))}
          </div>
        ) : filteredMovies.length > 0 ? (
          <div className="movie-grid">
            {filteredMovies.map(movie => (
              <MovieCard
                key={movie.id}
                id={movie.id}
                title={movie.title}
                poster_url={movie.poster_url}
                genre={movie.genre}
                duration={movie.duration}
                cinemaCount={movie.cinemaCount}
                minPrice={movie.minPrice}
              />
            ))}
          </div>
        ) : (
          <div className="empty-state flex flex-col items-center justify-center">
            <p className="text-muted mb-4">No movies matched your search criteria for this date.</p>
            <button className="btn btn-ghost" onClick={() => setSearchQuery('')}>
              Clear Search
            </button>
          </div>
        )}
      </section>

    </div>
  );
}
