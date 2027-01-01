// QFX and INI block GitHub, so a home computer scrapes them (see README).
// This fails the GitHub run, which sends an email, when that job stops working.
import "./env.mjs";

const { supabase } = await import("../lib/supabase.js");
const MAX_AGE_HOURS = 36;

for (const chain of ["QFX", "Ini Cinemas"]) {
  const { data, error } = await supabase
    .from("showtimes")
    .select("updated_at, cinemas!inner(chain_name)")
    .eq("cinemas.chain_name", chain)
    .order("updated_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);

  const ageHours = data.length ? (Date.now() - new Date(data[0].updated_at)) / 3600000 : Infinity;
  const stale = ageHours > MAX_AGE_HOURS;
  console.log(
    `${stale ? "❌" : "✅"} ${chain}: ${data.length ? `updated ${ageHours.toFixed(1)}h ago` : "no shows saved"}`
  );
  if (stale) process.exitCode = 1;
}
