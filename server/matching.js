import { COUNTRY_CODES } from "../shared/countries.js";

export const GENDERS = ["", "woman", "man", "nonbinary"];
export const TOPIC_THRESHOLD = 0.42;

export function parsePreferences(data) {
  if (
    !data ||
    typeof data !== "object" ||
    !GENDERS.includes(data.gender) ||
    !GENDERS.includes(data.seeking)
  )
    return null;
  const country = data.country === undefined ? "" : data.country;
  const countries = data.countries === undefined ? [] : data.countries;
  if ((country !== "" && !COUNTRY_CODES.includes(country)) ||
      !Array.isArray(countries) || countries.length > COUNTRY_CODES.length ||
      countries.some(code => !COUNTRY_CODES.includes(code)) ||
      new Set(countries).size !== countries.length) return null;
  // Pages already open before this release may still send a single topic.
  const vectors = data.vectors ?? (data.vector === null ? [] : [data.vector]);
  if (!Array.isArray(vectors) || vectors.length > 5 || vectors.some((v) =>
    !Array.isArray(v) || v.length !== 384 ||
    !v.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1) ||
    Math.abs(v.reduce((s, n) => s + n * n, 0) - 1) > 0.02))
    return null;
  return { gender: data.gender, seeking: data.seeking, country, countries, vectors, shareProfile: data.shareProfile === true };
}

export function similarity(a, b) {
  return a.reduce((sum, value, i) => sum + value * b[i], 0);
}

export function score(a, b) {
  if (
    (a.seeking && a.seeking !== b.gender) ||
    (b.seeking && b.seeking !== a.gender) ||
    (a.countries.length && !a.countries.includes(b.country)) ||
    (b.countries.length && !b.countries.includes(a.country))
  )
    return -1;
  if (a.vectors.length && b.vectors.length) {
    const value = Math.max(...a.vectors.flatMap((v) => b.vectors.map((w) => similarity(v, w))));
    return value >= TOPIC_THRESHOLD ? value : -1;
  }
  // A blank topic is a deliberate wildcard, independent of gender preferences.
  return 0;
}
