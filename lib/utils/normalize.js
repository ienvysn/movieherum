const NUMBER_WORDS = {
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
};

export function normalizeTitle(title) {
  if (!title) return "";

  let s = String(title)
    .normalize("NFKC")
    .toLowerCase()
    // normalize common unicode punctuation
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u00A0/g, " ")
    // remove bracketed format/extra info
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    // normalize possessives and quotes
    .replace(/['’]s\b/g, "s")
    .replace(/['’]/g, "")
    // treat separators as spaces (keeps "Dune - Part 3" meaningful)
    .replace(/[:\-\/|]+/g, " ")
    // "Hindi Dubbed" and "in 3D" describe a version, not another movie
    .replace(/\b(hindi|english|nepali|tamil|telugu)\s+(dubbed|version)\b/g, " ")
    .replace(/\bin\s+(2d|3d|imax|4dx)\b/g, " ")
    // keep alphanumerics as tokens
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!s) return "";

  const tokens = s
    .split(" ")
    .filter(Boolean)
    .filter((t) => !["2d", "3d", "imax", "4dx", "atmos", "dubbed", "subbed", "movie"].includes(t))
    .map((t) => NUMBER_WORDS[t] || t);

  return tokens.join(" ").replace(/\s+/g, " ").trim();
}
