import { test, expect } from "bun:test";
import { parsePreferences, score } from "./matching.js";

const blank = { gender: "", seeking: "", country: "", countries: [], vectors: [], shareProfile: false };
test("blank preferences match randomly; gender and topic are independent", () => {
  expect(score(blank, blank)).toBe(0);
  expect(score({ ...blank, gender: "woman" }, blank)).toBe(0);
  expect(score({ ...blank, seeking: "woman" }, blank)).toBe(-1);
  expect(
    score(
      { ...blank, gender: "woman", seeking: "man" },
      { ...blank, gender: "man", seeking: "woman" },
    ),
  ).toBe(0);
  expect(
    score(
      { ...blank, gender: "woman", seeking: "man" },
      { ...blank, gender: "man", seeking: "nonbinary" },
    ),
  ).toBe(-1);
  expect(score({ ...blank, vectors: [[1, 0]] }, blank)).toBe(0);
});
test("topics need semantic similarity without weakening gender constraints", () => {
  const a = { ...blank, vectors: [[1, 0]] };
  expect(score(a, { ...blank, vectors: [[0.6, 0.8]] })).toBeCloseTo(0.6);
  expect(score(a, { ...blank, vectors: [[0, 1]] })).toBe(-1);
  expect(score({ ...a, seeking: "woman" }, a)).toBe(-1);
  const several = { ...blank, vectors: [[0, 1], [-1, 0], [1, 0]] };
  expect(score(several, { ...blank, vectors: [[0.6, -0.8]] })).toBeCloseTo(0.6);
  expect(score({ ...several, seeking: "man" }, a)).toBe(-1);
  expect(score(a, { ...blank, vectors: [[0.419, Math.sqrt(1 - 0.419 ** 2)]] })).toBe(-1);
  expect(score(a, { ...blank, vectors: [[0.42, Math.sqrt(1 - 0.42 ** 2)]] })).toBe(0.42);
});
test("untrusted preferences reject malformed or nonnormalized vectors", () => {
  expect(parsePreferences(blank)).toEqual(blank);
  expect(parsePreferences({ ...blank, gender: "inferred" })).toBeNull();
  expect(parsePreferences({ ...blank, vectors: [Array(384).fill(0)] })).toBeNull();
  expect(
    parsePreferences({ ...blank, vectors: [Array(384).fill(Infinity)] }),
  ).toBeNull();
  expect(parsePreferences({ ...blank, vectors: [[1]] })).toBeNull();
  const v = [1, ...Array(383).fill(0)];
  expect(parsePreferences({ ...blank, vectors: Array(5).fill(v) })?.vectors).toHaveLength(5);
  expect(parsePreferences({ ...blank, vectors: Array(6).fill(v) })).toBeNull();
  expect(parsePreferences({ gender: "", seeking: "", vector: v })).toEqual({ ...blank, vectors: [v] });
});

test("country filters are mutual, optional and never infer an undisclosed country", () => {
  const a = { ...blank, country: "AU", countries: ["CA", "NZ"] };
  const b = { ...blank, country: "NZ", countries: ["AU"] };
  expect(score(a, b)).toBe(0);
  expect(score(b, a)).toBe(0);
  expect(score(a, { ...b, country: "US" })).toBe(-1);
  expect(score(a, { ...b, countries: ["GB"] })).toBe(-1);
  expect(score(a, blank)).toBe(-1);
  expect(score({ ...a, country: "" }, b)).toBe(-1);
  expect(score({ ...a, country: "" }, { ...b, countries: [] })).toBe(0);
  expect(score({ ...blank, country: "JP" }, blank)).toBe(0);
  expect(score({ ...a, seeking: "man" }, { ...b, gender: "woman" })).toBe(-1);
  expect(score({ ...a, vectors: [[1, 0]] }, { ...b, vectors: [[0, 1]] })).toBe(-1);
  expect(score({ ...a, vectors: [[1, 0]] }, { ...b, country: "US", vectors: [[1, 0]] })).toBe(-1);
});

test("country input accepts ISO codes and rejects unknown, duplicate or malformed values", () => {
  expect(parsePreferences({ ...blank, country: "AU", countries: ["NZ", "CA"] })?.countries).toEqual(["NZ", "CA"]);
  for (const country of [null, "Australia", "au", "ZZ", 1])
    expect(parsePreferences({ ...blank, country })).toBeNull();
  for (const countries of [null, "AU", ["ZZ"], ["AU", "AU"], [""]])
    expect(parsePreferences({ ...blank, countries })).toBeNull();
  expect(parsePreferences({ gender: "", seeking: "", vectors: [] })).toEqual(blank);
  expect(parsePreferences({ ...blank, shareProfile: true })?.shareProfile).toBe(true);
  expect(parsePreferences({ ...blank, shareProfile: "true" })?.shareProfile).toBe(false);
});
