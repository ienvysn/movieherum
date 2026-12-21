export const dynamic = "force-dynamic";

/**
 * QFX scraping is handled by scripts/scrape-qfx.mjs against QFX's public v3 API.
 * The GitHub Actions workflow runs that script in an isolated step
 * (continue-on-error) so QFX failures don't break the other scrapers.
 */
export default async function handler(req, res) {
  const authHeader = req.headers.authorization;
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  return res.status(200).json({
    success: false,
    message:
      "QFX HTTP scraper is disabled. Run: node scripts/scrape-qfx.mjs (v3 API). The daily workflow runs this automatically as an isolated step.",
  });
}
