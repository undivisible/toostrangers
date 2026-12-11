import { test, expect } from "bun:test";
import { parsePreferences, score } from "./matching.js";

const blank = { gender: "", seeking: "", vectors: [] };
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
