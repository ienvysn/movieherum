export const dynamic = "force-dynamic";

/**
 * QFX scraping is handled by the Playwright script (scripts/scrape-qfx.mjs)
 * because QFX web/API endpoints are protected by Cloudflare and block plain
 * server-side HTTP requests. The GitHub Actions workflow runs the script in an
 * isolated step (continue-on-error) so QFX failures don't break other scrapers.
 */
export default async function handler(req, res) {
  const authHeader = req.headers.authorization;
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  return res.status(200).json({
    success: false,
    message:
      "QFX HTTP scraper is disabled (Cloudflare blocks direct API requests). Run: node scripts/scrape-qfx.mjs (Playwright). The daily workflow runs this automatically as an isolated step.",
  });
}
