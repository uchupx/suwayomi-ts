import { test, expect } from "bun:test";
import { parseHtml } from "./jsoup.ts";

const doc = parseHtml(
  `<html><body>
    <a id="rel" href="/manga/1">one</a>
    <a id="abs" href="https://other.example/x">two</a>
    <a id="none">three</a>
    <img src="/i/a.png">
    <p>Block <span>inner</span> text</p>
    <div class="tag">Alpha Beta</div>
  </body></html>`,
  "https://example.com/list?page=2",
);

test("attr resolves abs: against document base url", () => {
  expect(doc.select("#rel").attr("abs:href")).toBe("https://example.com/manga/1");
  expect(doc.select("#abs").attr("abs:href")).toBe("https://other.example/x");
});

test("attr keeps raw value without abs: and returns empty string when missing", () => {
  expect(doc.select("#rel").attr("href")).toBe("/manga/1");
  expect(doc.select("#none").attr("abs:href")).toBe("");
  expect(doc.select("#none").attr("href")).toBe("");
  expect(doc.select("img").attr("abs:src")).toBe("https://example.com/i/a.png");
});

test("Elements-level attr delegates to first element", () => {
  expect(doc.select("#rel, #abs").attr("abs:href")).toBe("https://example.com/manga/1");
});

test("jsoup text semantics: block spacing and ownText (all direct text children)", () => {
  expect(doc.select("p").text()).toBe("Block inner text");
  expect(doc.select("p").first()!.ownText()).toBe("Block text");
});

test(":contains is case-insensitive substring over text", () => {
  expect(doc.select('div:contains("alpha beta")').size()).toBe(1);
  expect(doc.select('div:containsOwn("pha Beta")').size()).toBe(1);
});

// galleryadults reads its info block with .field-name:contains(Tag) .tags a: the label
// lives on the ancestor, so the predicate must be tested against it, not the <a>.
test("mid-chain pseudo filters the compound it is attached to", () => {
  const info = parseHtml(
    `<div id="info-block">
       <div class="field-name">Tags: <span class="tags"><a><span class="name">sole female</span></a><a><span class="name">stockings</span></a></span></div>
       <div class="field-name">Pages: <span class="tags"><a><span class="name">23</span></a></span></div>
     </div>`,
    "https://example.com/g/1/",
  );
  expect(info.select("#info-block .field-name:contains(Pages) .tags a").map((a) => a.text())).toEqual(["23"]);
  expect(info.select("#info-block .field-name:contains(Tags) .tags a").map((a) => a.text())).toEqual([
    "sole female",
    "stockings",
  ]);
  // combinator mid-chain, and a trailing pseudo still applies to the matched element
  expect(info.select(".field-name:contains(pages) > .tags a").size()).toBe(1);
  expect(info.select("a:not(.x):contains(sole)").size()).toBe(1);
});
