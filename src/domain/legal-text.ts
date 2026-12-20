/**
 * @fileoverview Ordered legal text, outline paths, and provision selectors.
 * @module domain/legal-text
 */

import {
  legalSuffixPattern,
  type ProvisionAddress,
  parseArticleNumber,
  parseArticleSuffix,
} from './contracts.js';

/** Structural levels shared by the article response and act export. */
export type LegalKind =
  | 'document'
  | 'preface'
  | 'preamble'
  | 'book'
  | 'part'
  | 'title'
  | 'chapter'
  | 'section'
  | 'subsection'
  | 'division'
  | 'article'
  | 'comma'
  | 'letter'
  | 'annex'
  | 'conclusions';

/** Strings are Markdown fragments in source order. A label can already be present in the body. */
export interface LegalNode {
  children: (LegalNode | string)[];
  heading?: string;
  headingMarkdown?: string;
  id?: string;
  kind: LegalKind;
  label: string;
  labelInText?: true;
  /** The chapter number was a lone dash in AKN. Older outlines used it as the path segment. */
  placeholder?: true;
}

interface Outline {
  children?: Outline[];
  children_omitted?: number;
  first_article?: string;
  heading?: string;
  kind: LegalKind;
  label: string;
  last_article?: string;
  path: string;
}

interface Part {
  children: Part[];
  node: LegalNode;
  path: string;
}

/**
 * Why a comma or letter selector on an existing article matched nothing: no comma carries the
 * label (or a range endpoint is missing or out of order), the comma lacks the letter, or the
 * comma label (or a range endpoint) is printed more than once.
 */
export type SelectorAbsence = 'comma_absent' | 'letter_absent' | 'comma_repeated';

/** Outcome of locating an article, comma, comma range, or letter within a legal text tree. */
export type ProvisionSelection =
  | { status: 'found'; node: LegalNode; nodes: LegalNode[] }
  | { status: 'selector_absent'; cause: SelectorAbsence }
  | { status: 'article_absent' }
  | { status: 'unsupported_address' };

const articleSuffix = legalSuffixPattern('(?:\\s*-\\s*|\\s+)?');
const articleLabel = new RegExp(
  `^(?:\\(\\(\\s*)?art(?:icolo)?\\.?\\s+(\\d+)(?:\\.([1-9]\\d*)|(?:\\s*-\\s*|\\s+)((?:${articleSuffix})(?:\\.[1-9]\\d*)?))?(?![\\w-])(?![./]\\d)`,
  'i',
);
const commaLabel = /^(?:\(\(\s*)?(\d+(?:\s*-\s*[a-z]+(?:\s*-\s*[a-z]+)?)?)(?:[.)]|(?=\s*\)\)))/i;
const letterLabel = /^(?:\(\(\s*)?([a-z]+(?:\s*-\s*[a-z]+(?:\s*-\s*[a-z]+)?)?)\)(?!\))/i;
const whitespace = /\s/;
const partSuffixPattern = new RegExp(
  `(?<=[a-z0-9])[ -](${legalSuffixPattern('[- ]?')})(?=$|[ ./-])`,
  'g',
);
const articleSelectorPattern = /^art \d+(?:\/\d+|[.-][^\s/[\]]*)?$/;
const allegatoPrefixPattern = /^allegato \S+$/;
const soleArticle = /^(?:articolo|art\.)\s+unico\.?$/i;

/** AKN may append a title. HTML requires the match to span the whole first line. */
export const printedAnnexPattern = /^allegato\s+(?:n\.?\s*)?(\d+)\.?(?=\s|$)/i;

/**
 * Split a per-article attachment label (such as `CODICE CIVILE-art. 1102` or
 * `Regolamento-art.194-quater`) into its trimmed group prefix and normalized `art. <tail>`.
 */
export function splitAttachmentArticle(
  label: string,
): { prefix: string; article: string } | undefined {
  const trimmed = label.trim();
  const pattern = /art/gi;
  let result: { prefix: string; article: string } | undefined;
  let match = pattern.exec(trimmed);
  while (match !== null) {
    const index = match.index;
    match = pattern.exec(trimmed);
    if (index === 0) continue;
    let tail = index + 3;
    if (trimmed[tail] === '.') {
      tail++;
      while (tail < trimmed.length && whitespace.test(trimmed[tail] ?? '')) tail++;
    } else {
      const afterArt = tail;
      while (tail < trimmed.length && whitespace.test(trimmed[tail] ?? '')) tail++;
      if (tail === afterArt) continue;
    }
    const digit = trimmed[tail];
    if (!digit || digit < '0' || digit > '9') continue;
    let end = index;
    while (end > 0 && whitespace.test(trimmed[end - 1] ?? '')) end--;
    const hadSpace = end < index;
    const hadHyphen = end > 0 && trimmed[end - 1] === '-';
    if (!hadSpace && !hadHyphen) continue;
    if (hadHyphen) {
      end--;
      while (end > 0 && whitespace.test(trimmed[end - 1] ?? '')) end--;
    }
    if (end === 0) continue;
    result = { prefix: trimmed.slice(0, end), article: `art. ${trimmed.slice(tail)}` };
  }
  return result;
}

/** Extract a verified legal label from a printed number or amendment line. */
export function legalLabel(kind: 'article' | 'comma' | 'letter', text: string): string | undefined {
  const trimmed = text.trim();
  if (kind !== 'article') {
    const pattern = kind === 'comma' ? commaLabel : letterLabel;
    return pattern
      .exec(trimmed)?.[1]
      ?.toLowerCase()
      .replace(/\s*-\s*|\s+/g, '-');
  }
  if (soleArticle.test(trimmed)) return '1';
  const match = articleLabel.exec(trimmed);
  const digits = match?.[1];
  if (!digits) return undefined;
  if (match[2] !== undefined) return `${digits}.${match[2]}`;
  if (match[3] !== undefined) {
    const parsed = parseArticleSuffix(match[3].replace(/\s*-\s*|\s+/g, '-'));
    return parsed ? `${digits}-${parsed.suffix}` : undefined;
  }
  return digits;
}

function articleMatchKey(article: string, suffix?: string): string | undefined {
  const parsedNumber = parseArticleNumber(article);
  if (!parsedNumber) return undefined;
  const numberDot = article.indexOf('.');
  const numberDecimal = numberDot < 0 ? '' : article.slice(numberDot + 1);
  if (suffix === undefined) return `${parsedNumber.base}|0|${numberDecimal}`;
  if (numberDecimal !== '') return undefined;
  const parsedSuffix = parseArticleSuffix(suffix);
  if (!parsedSuffix) return undefined;
  const suffixDot = parsedSuffix.suffix.indexOf('.');
  const suffixDecimal = suffixDot < 0 ? '' : parsedSuffix.suffix.slice(suffixDot + 1);
  return `${parsedNumber.base}|${parsedSuffix.ordinal}|${suffixDecimal}`;
}

function labelArticleKey(text: string): string | undefined {
  const parsed = legalLabel('article', text);
  if (!parsed) return undefined;
  const dash = parsed.indexOf('-');
  return dash < 0
    ? articleMatchKey(parsed)
    : articleMatchKey(parsed.slice(0, dash), parsed.slice(dash + 1));
}

function nodeArticleKey(label: string): string | undefined {
  const direct = labelArticleKey(label);
  if (direct !== undefined) return direct;
  const split = splitAttachmentArticle(label);
  return split ? labelArticleKey(split.article) : undefined;
}

function cleanText(text: string): string {
  return text
    .replace(/[\t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Render the selected subtree, retaining printed numbers and intervening legal text. */
export function renderLegalText(node: LegalNode): string {
  const text = node.children
    .map((child) => (typeof child === 'string' ? child : `\n\n${renderLegalText(child)}\n\n`))
    .join('');
  let title = node.labelInText ? undefined : node.label;
  // The outline can use a source ID for navigation, but it isn't part of the printed text.
  if (node.placeholder) title = node.heading ? undefined : '-';
  const opening = [title, node.headingMarkdown ?? node.heading].filter(Boolean).join(' ');
  const separator = node.kind === 'comma' || node.kind === 'letter' ? ' ' : '\n\n';
  return cleanText([opening, text.trim()].filter(Boolean).join(separator));
}

/** Find children of the specified kind without entering another section of the same kind. */
function descendants(node: LegalNode, kind: LegalKind): LegalNode[] {
  return node.children.flatMap((child) => {
    if (typeof child === 'string') return [];
    return child.kind === kind ? [child] : descendants(child, kind);
  });
}

function parts(node: LegalNode, parent = '', legacy = false): Part[] {
  const scopes = node.children
    .filter((child): child is LegalNode => typeof child !== 'string')
    .filter((child) => child.kind !== 'comma' && child.kind !== 'letter')
    .map((child) => {
      const label = legacy && child.placeholder ? '-' : child.label || child.id || child.kind;
      return { child, label, key: normalizePart(label) };
    });
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { key } of scopes) (seen.has(key) ? repeated : seen).add(key);
  return scopes.map(({ child, label, key }, index) => {
    const segment = repeated.has(key) ? `${label} [${child.id ?? index + 1}]` : label;
    const path = parent ? `${parent} / ${segment}` : segment;
    return { node: child, path, children: parts(child, path, legacy) };
  });
}

function describePart(entry: Part, depth: number): Outline {
  const { node, path, children } = entry;
  const articles =
    node.kind === 'article'
      ? [node]
      : node.kind === 'annex'
        ? findArticles(node)
        : descendants(node, 'article');
  const first = articles[0];
  const last = articles.at(-1);
  return {
    kind: node.kind,
    label: node.label,
    path,
    ...(node.heading && { heading: node.heading }),
    ...(node.kind !== 'article' &&
      first &&
      last && {
        first_article: first.label,
        last_article: last.label,
      }),
    ...(children.length &&
      (depth === 1
        ? { children_omitted: children.length }
        : { children: children.map((child) => describePart(child, depth - 1)) })),
  };
}

/** Build an outline with exact, reusable selectors in publication order. */
export function outlineLegalText(
  tree: LegalNode,
  selectedPath?: string,
  depth = Infinity,
): Outline[] {
  const outline = parts(tree);
  if (selectedPath === undefined) return outline.map((entry) => describePart(entry, depth));
  const entry = flattenParts(outline).find((part) => part.path === selectedPath);
  return entry ? [describePart(entry, depth)] : [];
}

function normalizePart(path: string): string {
  return path
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\(\(|\)\)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\b(?:articolo|art\.) ?(?=\d)|\b(?:articolo|art\.?) /g, 'art ')
    .replace(/ ?([/-]) ?/g, '$1')
    .replace(/\.(?=\/|$)/g, '')
    .replace(partSuffixPattern, (_, suffix: string) => `-${suffix.replace(/[- ]+/g, '')}`);
}

function flattenParts(entries: Part[]): Part[] {
  return entries.flatMap((entry) => [entry, ...flattenParts(entry.children)]);
}

function partArticles(entry: Part): Part[] {
  return entry.children.flatMap((child) => {
    if (child.node.kind === 'annex') return [];
    if (child.node.kind === 'article') return [child];
    return partArticles(child);
  });
}

function wholeArticleKey(text: string): string | undefined {
  if (soleArticle.test(text.trim())) return articleMatchKey('1');
  const normalized = normalizePart(text);
  if (!articleSelectorPattern.test(normalized)) return undefined;
  const parsed = legalLabel('article', normalized);
  if (!parsed || `art ${parsed}` !== normalized) return undefined;
  const dash = parsed.indexOf('-');
  return dash < 0
    ? articleMatchKey(parsed)
    : articleMatchKey(parsed.slice(0, dash), parsed.slice(dash + 1));
}

function matchesArticleText(
  text: string,
  target: string,
  selectorKey: string | undefined,
): boolean {
  if (selectorKey !== undefined) return wholeArticleKey(text) === selectorKey;
  return normalizePart(text) === target;
}

/** Resolve an exact path, Italian display label, heading, or source ID. */
export function selectPart(
  tree: LegalNode,
  selector: string,
  options?: { annex?: number },
): { node: LegalNode; path: string } | { candidate_paths: string[] } {
  const entries = flattenParts(parts(tree));
  const exact = entries.find((entry) => entry.path === selector);
  if (exact) return { node: exact.node, path: exact.path };
  // Recompute sibling disambiguators as well as ancestors for paths copied from older outlines.
  if (entries.some(({ node }) => node.placeholder)) {
    const previous = flattenParts(parts(tree, '', true)).find((entry) => entry.path === selector);
    const current = previous && entries.find((entry) => entry.node === previous.node);
    if (current) return { node: current.node, path: current.path };
  }
  const target = normalizePart(selector);
  const isArticle = articleSelectorPattern.test(target);
  const selectorKey = isArticle ? wholeArticleKey(selector) : undefined;
  const annex = options?.annex;
  if (annex !== undefined && isArticle) {
    const annexNode = descendants(tree, 'annex')[annex - 1];
    const group = annexNode ? entries.find((entry) => entry.node === annexNode) : undefined;
    const scoped = group
      ? partArticles(group).filter(({ node }) =>
          matchesArticleText(
            splitAttachmentArticle(node.label)?.article ?? node.label,
            target,
            selectorKey,
          ),
        )
      : [];
    const scopedMatch = scoped[0];
    return scoped.length === 1 && scopedMatch
      ? { node: scopedMatch.node, path: scopedMatch.path }
      : { candidate_paths: scoped.map(({ path }) => path) };
  }
  const matching = entries.filter(
    ({ node, path }) =>
      [path, node.label, node.id, node.heading, `${node.label} ${node.heading ?? ''}`].some(
        (label) => label && normalizePart(label) === target,
      ) ||
      (selectorKey !== undefined &&
        node.kind === 'article' &&
        matchesArticleText(node.label, target, selectorKey)),
  );
  const match = matching[0];
  if (matching.length === 1 && match) return { node: match.node, path: match.path };
  if (matching.length > 1) return { candidate_paths: matching.map(({ path }) => path) };

  const prefixMatches = allegatoPrefixPattern.test(target)
    ? entries.filter(
        ({ node }) => node.kind === 'annex' && normalizePart(node.label).startsWith(`${target} `),
      )
    : [];
  const prefixMatch = prefixMatches[0];
  if (prefixMatches.length === 1 && prefixMatch) {
    return { node: prefixMatch.node, path: prefixMatch.path };
  }

  const candidates = new Set<string>(prefixMatches.map(({ path }) => path));
  if (target.length > 0) {
    for (const { node, path } of entries) {
      if (isArticle && node.kind === 'article') {
        const split = splitAttachmentArticle(node.label);
        if (split && matchesArticleText(split.article, target, selectorKey)) {
          candidates.add(path);
          continue;
        }
      }
      const normalized = normalizePart(node.label);
      if (normalized.length > target.length && normalized.endsWith(target)) {
        const prev = normalized[normalized.length - target.length - 1];
        if (prev === '-' || prev === '/' || prev === ' ') candidates.add(path);
      }
    }
  }
  return { candidate_paths: [...candidates] };
}

function findArticles(node: LegalNode): LegalNode[] {
  return node.children.flatMap((child) => {
    if (typeof child === 'string' || child.kind === 'annex') return [];
    if (child.kind === 'article') return [child];
    return findArticles(child);
  });
}

function parsePrintedAnnex(label: string): { hasArabic: boolean; value?: number } {
  const digits = printedAnnexPattern.exec(label.trim())?.[1];
  if (!digits) return { hasArabic: false };
  const value = Number(digits);
  return Number.isFinite(value) ? { hasArabic: true, value } : { hasArabic: true };
}

/**
 * Extract the single finite printed Arabic `ALLEGATO N` number from top-level annex nodes,
 * returning `undefined` when absent, non-Arabic, or ambiguous.
 */
export function printedAnnexNumber(tree: LegalNode): number | undefined {
  let found: number | undefined;
  for (const node of descendants(tree, 'annex')) {
    const { value } = parsePrintedAnnex(node.label);
    if (value === undefined) continue;
    if (found !== undefined) return undefined;
    found = value;
  }
  return found;
}

/**
 * The part of the tree an annex selector covers. An article response is already the attachment
 * requested by its position, and only its first article prints an `ALLEGATO` number. That number is
 * lower than the position when an unnumbered attachment, such as an index, precedes it; a higher one
 * belongs to another attachment, while a single non-Arabic label (such as `Allegato I.1`) is kept.
 * An act export holds every attachment and labels it by its printed number, so a label is trusted
 * only at the requested position unless `codeAnnex` identifies a verified 1-based code annex.
 */
function annexScope(
  tree: LegalNode,
  annex: number | undefined,
  articleResponse: boolean,
  codeAnnex: boolean,
): LegalNode | undefined {
  if (annex === undefined) return tree;
  const annexes = descendants(tree, 'annex').map((node) => ({
    node,
    ...parsePrintedAnnex(node.label),
  }));
  if (codeAnnex && !articleResponse) return annexes[annex - 1]?.node;
  const [only, second] = annexes;
  if (articleResponse && !only) return tree;
  if (
    articleResponse &&
    only &&
    !second &&
    (!only.hasArabic || (only.value !== undefined && only.value < annex))
  ) {
    return only.node;
  }
  const [match, duplicate] = annexes.filter(({ value }) => value === annex);
  if (!match || duplicate) return undefined;
  return articleResponse || annexes.indexOf(match) === annex - 1 ? match.node : undefined;
}

/** Resolve article, comma range, or a letter on a single comma. A selector miss names its cause. */
export function selectProvision(
  tree: LegalNode,
  address: ProvisionAddress,
  options?: { articleResponse?: boolean; codeAnnex?: boolean },
): ProvisionSelection {
  const articleResponse = options?.articleResponse ?? false;
  const codeAnnex = options?.codeAnnex ?? false;
  const target = articleMatchKey(address.article, address.suffix);
  if (target === undefined) return { status: 'article_absent' };
  const scope = annexScope(tree, address.annex, articleResponse, codeAnnex);
  const articles = scope?.kind === 'article' ? [scope] : scope ? findArticles(scope) : [];
  const matches = articles.filter((node) => nodeArticleKey(node.label) === target);
  const node = matches[0];
  if (!node || matches.length !== 1) return { status: 'article_absent' };
  if (!address.comma) return { status: 'found', node, nodes: [node] };

  const commi = descendants(node, 'comma');
  const labels = commi.map((comma) => legalLabel('comma', comma.label));
  if (!labels.some(Boolean)) return { status: 'unsupported_address' };
  const repeated = (comma: string | undefined) =>
    labels.indexOf(comma) !== labels.lastIndexOf(comma);
  const selector = address.comma.toLowerCase();
  const exact = commi[labels.indexOf(selector)];
  if (exact) {
    if (repeated(selector)) return { status: 'selector_absent', cause: 'comma_repeated' };
    if (!address.letter) return { status: 'found', node, nodes: [exact] };
    const letter = descendants(exact, 'letter').find(
      (item) => legalLabel('letter', item.label) === address.letter?.toLowerCase(),
    );
    return letter
      ? { status: 'found', node, nodes: [letter] }
      : { status: 'selector_absent', cause: 'letter_absent' };
  }

  const range = /^(\d+(?:-[a-z]+(?:-[a-z]+)?)?)(?:\.\.|-)(\d+(?:-[a-z]+(?:-[a-z]+)?)?)$/i.exec(
    selector,
  );
  if (!range || address.letter) return { status: 'selector_absent', cause: 'comma_absent' };
  const start = labels.indexOf(range[1]);
  const end = labels.indexOf(range[2]);
  if (start < 0 || end < 0) return { status: 'selector_absent', cause: 'comma_absent' };
  // A repeated endpoint outranks a reversed range: no reordering of the endpoints can select it.
  if (repeated(range[1]) || repeated(range[2]))
    return { status: 'selector_absent', cause: 'comma_repeated' };
  return end >= start
    ? { status: 'found', node, nodes: commi.slice(start, end + 1) }
    : { status: 'selector_absent', cause: 'comma_absent' };
}

function numberedCommi(node: LegalNode): { number: string; node: LegalNode }[] {
  return descendants(node, 'comma').flatMap((comma) => {
    const number = legalLabel('comma', comma.label);
    return number ? [{ number, node: comma }] : [];
  });
}

/** Detect the structure at Normattiva's observed first split boundary. */
export function mayBeFirstArticleFragment(node: LegalNode): boolean {
  const commi = numberedCommi(node);
  if (commi[0]?.number !== '1') return false;
  let previous = 1;
  for (const { number } of commi) {
    const base = Number(number.split('-')[0]);
    if (base < previous) return false;
    previous = base;
  }
  return previous === 100;
}

/** Report printed addressable comma labels and complete rendered lengths. */
export function outlineCommi(
  node: LegalNode,
): { label: string; heading?: string; characters: number }[] {
  return numberedCommi(node).map(({ number, node: comma }) => ({
    label: number,
    ...(comma.heading && { heading: comma.heading }),
    characters: Array.from(renderLegalText(comma)).length,
  }));
}
