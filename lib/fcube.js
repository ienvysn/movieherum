import * as cheerio from "cheerio";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

// Rates from https://fcubecinemas.com/ticketrates
function getPrice(cubeName, isoDate, hour, is3D) {
  const day = new Date(isoDate).getUTCDay();
  const isOffer = hour < 9 || day === 2 || day === 3;
  const isWeekday = day === 1 || day === 4;
  const base = isOffer ? 240 : isWeekday ? 380 : 480;
  return base + (/cube 3/i.test(cubeName) ? 100 : 0) + (is3D ? 80 : 0);
}

// Tabs show only "Jan 01", so take the year from today and roll over in December.
function tabDate(label, today) {
  const match = label.trim().match(/^([a-z]{3})[a-z]*\s+(\d{1,2})$/i);
  const month = match ? MONTHS.indexOf(match[1].toLowerCase()) + 1 : 0;
  if (!month) throw new Error(`Unreadable FCube date tab: "${label.trim()}"`);
  const [year, currentMonth] = today.split("-").map(Number);
  const showYear = month < currentMonth ? year + 1 : year;
  return `${showYear}-${String(month).padStart(2, "0")}-${match[2].padStart(2, "0")}`;
}

/** Reads every day tab on FCube's homepage. */
export function parseFcubeHome(html, today) {
  const $ = cheerio.load(html);
  const movies = [];

  for (const tab of $(".ms-thumb[data-id]").toArray()) {
    const date = tabDate($(tab).text().replace(/\s+/g, " "), today);

    for (const card of $(`[id="${$(tab).attr("data-id")}"] .posterCard`).toArray()) {
      const title = $(card).find(".movie-header span.text-white").text().trim();
      const shows = [];

      for (const cube of $(card).find(".cube-details").toArray()) {
        const cubeName = $(cube).find("span").first().text().trim();
        // Only bookable showtimes expose data-movie; disabled/sold-out slots do not.
        for (const slot of $(cube).find("a.show-time[data-movie]").toArray()) {
          const match = $(slot).text().match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
          if (!match) continue;
          const hour = (Number(match[1]) % 12) + (match[3].toUpperCase() === "PM" ? 12 : 0);
          const path = $(slot).attr("data-movie");
          shows.push({
            startTime: `${date}T${String(hour).padStart(2, "0")}:${match[2]}:00`,
            price: getPrice(cubeName, date, hour, /\b3d\b/i.test(title)),
            path: path.includes("/show/") ? path : null,
          });
        }
      }

      movies.push({
        title,
        image: $(card).find(".movie-poster-wrapper img").attr("src") || null,
        genre: $(card).find(".fa-comment").next("span").text().replace(/\s+/g, " ").trim() || null,
        shows,
      });
    }
  }
  return movies;
}
