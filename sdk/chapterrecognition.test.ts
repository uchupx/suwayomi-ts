import { expect, test } from "bun:test";
import { parseChapterNumber } from "./chapterrecognition.ts";

// Cases from the ChapterRecognition.kt docstrings.
test("ch.xx basic case", () => {
  expect(parseChapterNumber("Mokushiroku Alice", "Mokushiroku Alice Vol.1 Ch. 4: Misrepresentation")).toBe(4);
});

test("bare number after title", () => {
  expect(parseChapterNumber("Bleach", "Bleach 567: Down With Snowwhite")).toBe(567);
});

test("unwanted vol/version tags stripped first", () => {
  expect(parseChapterNumber("Prison School", "Prison School 12 v.1 vol004 version1243 volume64")).toBe(12);
});

test("special suffix -> x.97", () => {
  expect(parseChapterNumber("One Piece", "One Piece 12 special")).toBeCloseTo(12.97, 5);
});

test("alpha postfix x.a -> x.1", () => {
  expect(parseChapterNumber("X", "X 12.a")).toBeCloseTo(12.1, 5);
});

test("decimal sub-chapter", () => {
  expect(parseChapterNumber("X", "Chapter 12.5")).toBeCloseTo(12.5, 5);
});

test("komiku-style name", () => {
  expect(parseChapterNumber("The Ruler Of Darkness", "Chapter 40")).toBe(40);
});

test("known chapter number passes through", () => {
  expect(parseChapterNumber("X", "garbage", 3.5)).toBe(3.5);
  expect(parseChapterNumber("X", "garbage", -2)).toBe(-2);
});

test("no digits leaves -1", () => {
  expect(parseChapterNumber("X", "Prologue", -1)).toBe(-1);
});

test("hyphen/comma normalize to dot", () => {
  expect(parseChapterNumber("X", "Ch. 12-5", -1)).toBeCloseTo(12.5, 5);
});
