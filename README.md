# 🎬 FlimHerum (https://flimherum.vercel.app/)

FlimHerum is a premium, real-time movie showtime aggregator designed to simplify the cinema-going experience in Nepal. It brings together data from all major cinema chains into a single, beautiful interface.

## ✨ Features

- **Real-time Updates**: Instant showtime information across all major Nepali cinema chains.
- **Premium UI/UX**: Modern, dark-themed interface with smooth animations and responsive design.
- **Smart Filtering**: Search by movie title and filter by date to find exactly what you're looking for.
- **Centralized Database**: Efficient storage and retrieval of movie metadata and showtimes.
- **Enriched Metadata**: Integrated with high-quality posters, genres, and movie details.
- **Automated Updates**: Scheduled background tasks to keep showtimes up-to-date.

## 🏛️ Supported Cinemas

FilmHerum currently aggregates showtimes from:
- [x] QFX Cinemas
- [x] Big Movies
- [x] One Cinemas
- [x] Ranjana Cineplex
- [x] FCube Cinemas
- [x] CK Cinemas
- [x] Infinity Digital Cinema
- [x] Ini Cinemas

## 🛠️ Tech Stack

- **Framework**: [Next.js 15](https://nextjs.org/)
- **Frontend**: React 19, Vanilla CSS (Glassmorphism), Lucide Icons
- **Backend**: Next.js API Routes
- **Database**: [Supabase](https://supabase.com/)
- **External APIs**: TMDB (The Movie Database)

## 🔄 Scraping

- **GitHub Actions** scrapes Big Movies, Ranjana, Infinity, CK, One and FCube twice a day.
- **A home computer** scrapes QFX and Ini, because both block GitHub's servers. The systemd user timer `movieherum-scrape.timer` runs `scripts/scrape-qfx.mjs` and `scripts/scrape-ini.mjs` at 06:30 and 21:30, and catches up after the computer was off.
  - Run now: `systemctl --user start movieherum-scrape`
  - See logs: `journalctl --user -u movieherum-scrape`
- The GitHub run fails (and GitHub emails you) when a cinema breaks, returns no shows, or the QFX or Ini data is over 36 hours old.
- GitHub switches off scheduled runs after 60 days without a commit. Re-enable them from the Actions tab.
- Run the tests: `node --test lib/*.test.js lib/utils/*.test.js`
