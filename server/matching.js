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
  const v = data.vector;
  if (
    v !== null &&
    (!Array.isArray(v) ||
      v.length !== 384 ||
      !v.every(
        (n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1,
      ))
  )
    return null;
  if (v !== null && Math.abs(v.reduce((s, n) => s + n * n, 0) - 1) > 0.02)
    return null;
  return { gender: data.gender, seeking: data.seeking, vector: v };
}

export function similarity(a, b) {
  return a.reduce((sum, value, i) => sum + value * b[i], 0);
}

export function score(a, b) {
  if (
    (a.seeking && a.seeking !== b.gender) ||
    (b.seeking && b.seeking !== a.gender)
  )
    return -1;
  if (a.vector && b.vector) {
    const value = similarity(a.vector, b.vector);
    return value >= TOPIC_THRESHOLD ? value : -1;
  }
  // A blank topic is a deliberate wildcard, independent of gender preferences.
  return 0;
}
