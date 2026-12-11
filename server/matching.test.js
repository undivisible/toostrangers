import { test, expect } from "bun:test";
import { parsePreferences, score } from "./matching.js";

const blank = { gender: "", seeking: "", vector: null };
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
  expect(score({ ...blank, vector: [1, 0] }, blank)).toBe(0);
});
test("topics need semantic similarity without weakening gender constraints", () => {
  const a = { ...blank, vector: [1, 0] };
  expect(score(a, { ...blank, vector: [0.6, 0.8] })).toBeCloseTo(0.6);
  expect(score(a, { ...blank, vector: [0, 1] })).toBe(-1);
  expect(score({ ...a, seeking: "woman" }, a)).toBe(-1);
});
test("untrusted preferences reject malformed or nonnormalized vectors", () => {
  expect(parsePreferences(blank)).toEqual(blank);
  expect(parsePreferences({ ...blank, gender: "inferred" })).toBeNull();
  expect(parsePreferences({ ...blank, vector: Array(384).fill(0) })).toBeNull();
  expect(
    parsePreferences({ ...blank, vector: Array(384).fill(Infinity) }),
  ).toBeNull();
  expect(parsePreferences({ ...blank, vector: [1] })).toBeNull();
});
