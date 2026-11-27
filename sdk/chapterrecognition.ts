/**
 * Port of eu.kanade.tachiyomi.util.chapter.ChapterRecognition (Suwayomi-Server).
 * Server-side fallback when a source leaves SChapter.chapter_number = -1,
 * mirroring Chapter.kt:157 — ports stay thin, recognition lives here.
 * "-R> = regex conversion." comments kept from the Kotlin for audit.
 */

const NUMBER_PATTERN = "([0-9]+)(\\.[0-9]+)?(\\.?[a-z]+)?";

/**
 * All cases with Ch.xx
 * Mokushiroku Alice Vol.1 Ch. 4: Misrepresentation -R> 4
 */
const basic = new RegExp(`(?<=ch\\.) *${NUMBER_PATTERN}`);

/**
 * Example: Bleach 567: Down With Snowwhite -R> 567
 */
const number = new RegExp(NUMBER_PATTERN, "g");

/**
 * Regex used to remove unwanted tags
 * Example Prison School 12 v.1 vol004 version1243 volume64 -R> Prison School 12
 */
const unwanted = /\b(?:v|ver|vol|version|volume|season|s)[^a-z]?[0-9]+/g;

/**
 * Regex used to remove unwanted whitespace
 * Example One Piece 12 special -R> One Piece 12special
 */
const unwantedWhiteSpace = /\s(?=extra|special|omake)/g;

/** x.a -> x.1, x.b -> x.2, etc */
function parseAlphaPostFix(alpha: string): number {
  const n = alpha.charCodeAt(0) - ("a".charCodeAt(0) - 1);
  if (n >= 10) return 0.0;
  return n / 10.0;
}

/**
 * Check for decimal in received strings
 * @param decimal decimal value of regex
 * @param alpha alpha value of regex
 * @return decimal/alpha float value
 */
function checkForDecimal(decimal: string | undefined, alpha: string | undefined): number {
  if (decimal !== undefined && decimal !== "") {
    return Number.parseFloat(decimal);
  }

  if (alpha !== undefined && alpha !== "") {
    if (alpha.includes("extra")) {
      return 0.99;
    }

    if (alpha.includes("omake")) {
      return 0.98;
    }

    if (alpha.includes("special")) {
      return 0.97;
    }

    const trimmedAlpha = alpha.replace(/^\.+/, "");
    if (trimmedAlpha.length === 1) {
      return parseAlphaPostFix(trimmedAlpha.charAt(0));
    }
  }

  return 0.0;
}

/** Check if chapter number is found and return it */
function getChapterNumberFromMatch(match: RegExpExecArray | RegExpMatchArray): number {
  const initial = Number.parseFloat(match[1]!);
  const subChapterDecimal = match[2];
  const subChapterAlpha = match[3];
  const addition = checkForDecimal(subChapterDecimal, subChapterAlpha);
  return initial + addition;
}

export function parseChapterNumber(
  mangaTitle: string,
  chapterName: string,
  chapterNumber: number | null = null,
): number {
  // If chapter number is known return.
  if (chapterNumber !== null && (chapterNumber === -2 || chapterNumber > -1)) {
    return chapterNumber;
  }

  // Get chapter title with lower case
  const cleanChapterName = chapterName
    .toLowerCase()
    // Remove manga title from chapter title.
    .replaceAll(mangaTitle.toLowerCase(), "")
    .trim()
    // Remove comma's or hyphens.
    .replaceAll(",", ".")
    .replaceAll("-", ".")
    // Remove unwanted white spaces.
    .replace(unwantedWhiteSpace, "");

  const matches = [...cleanChapterName.matchAll(number)];

  if (matches.length === 0) {
    return chapterNumber ?? -1.0;
  }

  if (matches.length > 1) {
    // Remove unwanted tags.
    const name = cleanChapterName.replace(unwanted, "");
    // Check base case ch.xx
    const basicMatch = basic.exec(name);
    if (basicMatch) return getChapterNumberFromMatch(basicMatch);

    // need to find again first number might already removed
    const numberMatch = number.exec(name);
    number.lastIndex = 0;
    if (numberMatch) return getChapterNumberFromMatch(numberMatch);
  }

  // return the first number encountered
  return getChapterNumberFromMatch(matches[0]!);
}
