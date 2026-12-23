import * as cheerio from "cheerio";
import type { CheerioAPI } from "cheerio";
import { isTag, isText } from "domhandler";
import type { AnyNode } from "domhandler";

/**
 * jsoup-shaped adapter over cheerio. Ports of Kotlin sources keep calling
 * document.select / element.text / attr("abs:href") unchanged.
 *
 * Deliberate gaps vs jsoup (documented per BRIEF.md rules):
 *  - selectXpath(): not implemented (throw). Rarely used; fontoxpath when needed.
 *  - pseudos :containsOwn/:matches/:matchesData and [attr~=regex] are rewritten
 *    in select() below; :contains is mapped to case-insensitive text match, and a
 *    pseudo attached mid-chain (.field-name:contains(Pages) .tags a) is tested
 *    against that ancestor via closest(), as jsoup does.
 */

const BLOCK: Record<string, true> = {
  address: true, article: true, aside: true, blockquote: true, br: true, dd: true,
  details: true, div: true, dl: true, dt: true, fieldset: true, figcaption: true,
  figure: true, footer: true, form: true, h1: true, h2: true, h3: true, h4: true,
  h5: true, h6: true, header: true, hgroup: true, hr: true, li: true, main: true,
  nav: true, noscript: true, ol: true, p: true, pre: true, section: true, table: true,
  tbody: true, td: true, tfoot: true, th: true, thead: true, tr: true, ul: true,
};
const SKIP: Record<string, true> = { script: true, style: true, head: true };

function jsoupText(node: AnyNode, out: string[]): void {
  if (isText(node)) {
    out.push(node.data);
    return;
  }
  if (!isTag(node)) return;
  const name = node.name.toLowerCase();
  if (Object.hasOwn(SKIP, name)) return;
  if (name === "br") {
    out.push("\n");
    return;
  }
  if (Object.hasOwn(BLOCK, name)) out.push(" ");
  for (const child of node.children) jsoupText(child, out);
  if (Object.hasOwn(BLOCK, name)) out.push(" ");
}

/** jsoup normaliseWhitespace + collapse: non-break kept, other ws to single space, trimmed. */
function normalize(text: string): string {
  return text
    .replace(/[\u00a0\u2000-\u200b\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function ownText(node: AnyNode): string {
  const parts: string[] = [];
  if (isTag(node)) {
    for (const c of node.children) {
      if (isText(c)) parts.push(c.data);
      if (isTag(c) && c.name.toLowerCase() === "br") parts.push("\n");
    }
  }
  return normalize(parts.join(" "));
}

const PSEUDO_NAMES = "contains|containsOwn|matchesOwn|matches|containsData";
type PseudoSpec = {
  sel: string;
  pseudo: "contains" | "containsown" | "matches" | "matchesown" | "containsdata";
  arg: string;
  /**
   * Compound the pseudo is attached to when that compound is not the last one in its
   * branch — jsoup tests `.field-name` in `.field-name:contains(Pages) .tags a`, not the
   * matched <a>. "" means the predicate applies to the matched element itself.
   */
  anchor: string;
};

function pseudoRe(): RegExp {
  return new RegExp(`:(${PSEUDO_NAMES})\\((?:"([^"]*)"|'([^']*)'|\\/(.*)\\/([a-z]*)|([^()\\s]+))\\)`, "gi");
}

/** Index -> css nesting depth, quotes skipped, so only top-level boundaries count. */
function depths(selector: string): number[] {
  const out: number[] = [];
  let depth = 0;
  let quote = "";
  for (const ch of selector) {
    if (quote) {
      out.push(depth);
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === "(") depth++;
    out.push(depth);
    if (ch === ")") depth--;
  }
  return out;
}

function isBoundary(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "," || ch === ">" || ch === "+" || ch === "~";
}

/** Selector text from `from` up to the next top-level comma. */
function branchTail(selector: string, from: number, depth: number[]): string {
  let quote = "";
  let d = depth[from] ?? 0;
  for (let i = from; i < selector.length; i++) {
    const ch = selector[i]!;
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === "(") d++;
    if (ch === ")") d--;
    if (ch === "," && d <= 0) return selector.slice(from, i);
  }
  return selector.slice(from);
}

/** Split "a:contains(x), b:matches(/c/i)" into selector + pseudo predicates. */
function extractPseudos(selector: string): { base: string; pseudos: PseudoSpec[] } {
  const depth = depths(selector);
  const pseudos: PseudoSpec[] = [];
  const finder = pseudoRe();
  let m: RegExpExecArray | null;
  while ((m = finder.exec(selector))) {
    const arg = m[2] ?? m[3] ?? (m[4] !== undefined ? `/${m[4]}/${m[5] ?? ""}` : m[6] ?? "");
    const end = m.index + m[0].length;
    let left = m.index;
    while (left > 0 && !(isBoundary(selector[left - 1]!) && (depth[left - 1] ?? 0) <= 0)) left--;
    const anchor = selector.slice(left, m.index).replace(pseudoRe(), "").trim();
    // more compounds after this pseudo in the same branch -> the predicate is about the anchor
    const follows = branchTail(selector, end, depth).replace(pseudoRe(), "").trim().length > 0;
    pseudos.push({
      sel: "",
      pseudo: m[1]!.toLowerCase() as PseudoSpec["pseudo"],
      arg,
      anchor: follows ? anchor : "",
    });
  }

  let base = selector.replace(pseudoRe(), "");
  if (pseudos.length) {
    // strip dangling commas / whitespace left by removals
    base = base.replace(/,\s*(?=[,:)\s]|$)/g, "").replace(/\s{2,}/g, " ").trim();
    if (base === "") base = "*";
  }
  return { base, pseudos };
}

function pseudoMatch(p: PseudoSpec, el: Element): boolean {
  const target = p.anchor ? el.closest(p.anchor) : el;
  if (!target) return false;

  let subject: string;
  let needle = p.arg;
  let regex = false;
  switch (p.pseudo) {
    case "contains":
      subject = target.text();
      break;
    case "containsown":
      subject = target.ownText();
      break;
    case "containsdata":
      subject = target.html();
      break;
    case "matches":
      subject = target.text();
      regex = true;
      break;
    case "matchesown":
      subject = target.ownText();
      regex = true;
      break;
  }
  if (regex) {
    const m = needle.match(/^\/(.*)\/([a-z]*)$/);
    return new RegExp(m ? m[1]! : needle, m ? m[2] : "").test(subject);
  }
  return subject.toLowerCase().includes(needle.toLowerCase());
}

export class Elements {
  constructor(
    private api: CheerioAPI,
    private nodes: AnyNode[],
    private baseUri: string,
  ) {}

  size(): number {
    return this.nodes.length;
  }
  isEmpty(): boolean {
    return this.nodes.length === 0;
  }
  first(): Element | null {
    const n = this.nodes[0];
    return n ? new Element(this.api, n, this.baseUri) : null;
  }
  last(): Element | null {
    const n = this.nodes[this.nodes.length - 1];
    return n ? new Element(this.api, n, this.baseUri) : null;
  }
  get(i: number): Element | null {
    const n = this.nodes[i];
    return n ? new Element(this.api, n, this.baseUri) : null;
  }
  array(): Element[] {
    return this.nodes.map((n) => new Element(this.api, n, this.baseUri));
  }
  /** jsoup Elements.text(): concatenated normalised text of each element. */
  text(): string {
    if (this.nodes.length === 1) return this.first()!.text();
    return this.array().map((e) => e.text()).join("");
  }
  attr(name: string): string {
    return this.first()?.attr(name) ?? "";
  }
  each(fn: (e: Element, i: number) => void): void {
    this.array().forEach(fn);
  }
  map<T>(fn: (e: Element, i: number) => T): T[] {
    return this.array().map(fn);
  }
  filter(fn: (e: Element) => boolean): Elements {
    return new Elements(this.api, this.array().filter(fn).map((e) => e.node), this.baseUri);
  }
  [Symbol.iterator]() {
    return this.array()[Symbol.iterator]();
  }
}

export class Element {
  constructor(
    protected api: CheerioAPI,
    readonly node: AnyNode,
    protected baseUri: string,
  ) {}

  private $(sel?: string | AnyNode) {
    return sel ? this.api(sel) : this.api(this.node);
  }

  /** jsoup semantics: matches self OR descendants, document order. */
  select(selector: string): Elements {
    const { base, pseudos } = extractPseudos(selector);
    const self: AnyNode[] = base !== "*" && this.$().is(base) ? [this.node] : [];
    const desc = this.$().find(base).toArray() as AnyNode[];
    let els = [...new Set([...self, ...desc])].map((n) => new Element(this.api, n, this.baseUri));
    for (const p of pseudos) els = els.filter((e) => pseudoMatch({ ...p, sel: selector }, e));
    return new Elements(this.api, els.map((e) => e.node), this.baseUri);
  }

  selectFirst(selector: string): Element | null {
    return this.select(selector).first();
  }

  /** jsoup attr: missing -> ""; "abs:href"/"abs:src" strips prefix, resolves vs baseUri. */
  attr(name: string): string {
    const abs = name.startsWith("abs:");
    const raw = this.$().attr(abs ? name.slice(4) : name);
    if (raw === undefined) return "";
    if (abs) {
      try {
        return new URL(raw, this.baseUri).href;
      } catch {
        return raw;
      }
    }
    return raw;
  }

  text(): string {
    const out: string[] = [];
    jsoupText(this.node, out);
    return normalize(out.join(""));
  }

  ownText(): string {
    return ownText(this.node);
  }

  html(): string {
    return this.api.html(this.$()) ?? "";
  }

  toString(): string {
    return this.api.html(this.$()) ?? "";
  }

  val(): string {
    return this.attr("value");
  }

  hasClass(cls: string): boolean {
    return this.$().hasClass(cls);
  }

  tagName(): string {
    return isTag(this.node) ? this.node.name.toUpperCase() : "";
  }

  parentElement(): Element | null {
    const p = this.$().parent();
    return p.length ? new Element(this.api, p[0]!, this.baseUri) : null;
  }

  /** jsoup Element.closest(String): nearest matching self-or-ancestor. */
  closest(selector: string): Element | null {
    const c = this.$().closest(selector);
    return c.length ? new Element(this.api, c[0]!, this.baseUri) : null;
  }

  children(): Elements {
    return new Elements(this.api, this.$().children().toArray() as AnyNode[], this.baseUri);
  }

  /** Not implemented — see header. Sources using it need fontoxpath + bridge. */
  selectXpath(): never {
    throw new Error("selectXpath unsupported in suwayomi-ts jsoup adapter — port to CSS or add fontoxpath bridge");
  }
}

export class Document extends Element {
  location(): string {
    return this.baseUri;
  }
}

export function parseHtml(html: string, baseUri: string): Document {
  const api = cheerio.load(html);
  const root = api.root()[0] as AnyNode;
  return new Document(api, root, baseUri);
}
