/**
 * @fileoverview Ordered legal text, outline paths, and provision selectors.
 * @module domain/legal-text
 */

import type { ProvisionAddress } from './contracts.js';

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

type ProvisionSelection =
  | { status: 'found'; node: LegalNode; nodes: LegalNode[] }
  | { status: 'selector_absent'; cause: SelectorAbsence }
  | { status: 'article_absent' }
  | { status: 'unsupported_address' };

const articleLabel =
  /^(?:\(\(\s*)?art(?:icolo)?\.?\s+(\d+(?:(?:\s*-\s*|\s+)(?:bis|ter|quater|quinquies|sexies|septies|octies|novies|decies|[a-z]+decies|vicies))?)(?![\w-])/i;
const commaLabel = /^(?:\(\(\s*)?(\d+(?:\s*-\s*[a-z]+)?)(?:[.)]|(?=\s*\)\)))/i;
const letterLabel = /^(?:\(\(\s*)?([a-z]+(?:\s*-\s*[a-z]+)?)\)(?!\))/i;
const labelPatterns = { article: articleLabel, comma: commaLabel, letter: letterLabel };

/** Extract a verified legal label from a printed number or amendment line. */
export function legalLabel(kind: 'article' | 'comma' | 'letter', text: string): string | undefined {
  return labelPatterns[kind]
    .exec(text.trim())?.[1]
    ?.toLowerCase()
    .replace(/\s*-\s*|\s+/g, '-');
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
  const title = node.labelInText ? undefined : node.label;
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

function parts(node: LegalNode, parent = ''): Part[] {
  const scopes = node.children
    .filter((child): child is LegalNode => typeof child !== 'string')
    .filter((child) => child.kind !== 'comma' && child.kind !== 'letter')
    .map((child) => {
      const label = child.label || child.id || child.kind;
      return { child, label, key: normalizePart(label) };
    });
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { key } of scopes) (seen.has(key) ? repeated : seen).add(key);
  return scopes.map(({ child, label, key }, index) => {
    const segment = repeated.has(key) ? `${label} [${child.id ?? index + 1}]` : label;
    const path = parent ? `${parent} / ${segment}` : segment;
    return { node: child, path, children: parts(child, path) };
  });
}

function describePart(entry: Part, depth: number): Outline {
  const { node, path, children } = entry;
  const articles = node.kind === 'article' ? [node] : descendants(node, 'article');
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
    .replace(/\b(?:articolo|art\.?)\s+/g, 'art ')
    .replace(/\s*([/-])\s*/g, '$1')
    .replace(/\.(?=\/|$)/g, '')
    .replace(/\s+/g, ' ');
}

function flattenParts(entries: Part[]): Part[] {
  return entries.flatMap((entry) => [entry, ...flattenParts(entry.children)]);
}

/** Resolve an exact path, Italian display label, heading, or source ID. */
export function selectPart(
  tree: LegalNode,
  selector: string,
): { node: LegalNode; path: string } | { candidate_paths: string[] } {
  const entries = flattenParts(parts(tree));
  const exact = entries.find((entry) => entry.path === selector);
  if (exact) return { node: exact.node, path: exact.path };
  const target = normalizePart(selector);
  const matching = entries.filter(({ node, path }) =>
    [path, node.label, node.id, node.heading, `${node.label} ${node.heading ?? ''}`].some(
      (label) => label && normalizePart(label) === target,
    ),
  );
  const match = matching[0];
  return matching.length === 1 && match
    ? { node: match.node, path: match.path }
    : { candidate_paths: matching.map(({ path }) => path) };
}

function findArticles(node: LegalNode): LegalNode[] {
  return node.children.flatMap((child) => {
    if (typeof child === 'string' || child.kind === 'annex') return [];
    if (child.kind === 'article') return [child];
    return findArticles(child);
  });
}

/**
 * The part of the tree an annex selector covers. An article response is already the attachment
 * requested by its position, and only its first article prints an `ALLEGATO` number. That number is
 * lower than the position when an unnumbered attachment, such as an index, precedes it; a higher one
 * belongs to another attachment. An act export holds every attachment and labels it by its printed
 * number, so a label is trusted only at the requested position: after an index, `Allegato 2` is the
 * third attachment.
 */
function annexScope(
  tree: LegalNode,
  annex: number | undefined,
  articleResponse: boolean,
): LegalNode | undefined {
  if (annex === undefined) return tree;
  const annexes = descendants(tree, 'annex').map((node) => ({
    node,
    printed: Number(/^allegato\s+(\d+)(?:\.|\s|$)/i.exec(node.label)?.[1]),
  }));
  const [only, second] = annexes;
  if (articleResponse && !only) return tree;
  if (articleResponse && only && !second && only.printed < annex) return only.node;
  const [match, duplicate] = annexes.filter(({ printed }) => printed === annex);
  if (!match || duplicate) return undefined;
  return articleResponse || annexes.indexOf(match) === annex - 1 ? match.node : undefined;
}

/** Resolve article, comma range, or a letter on a single comma. A selector miss names its cause. */
export function selectProvision(
  tree: LegalNode,
  address: ProvisionAddress,
  { articleResponse = false }: { articleResponse?: boolean } = {},
): ProvisionSelection {
  const target = [address.article, address.suffix].filter(Boolean).join('-').toLowerCase();
  const scope = annexScope(tree, address.annex, articleResponse);
  const articles = scope?.kind === 'article' ? [scope] : scope ? findArticles(scope) : [];
  const matches = articles.filter((node) => legalLabel('article', node.label) === target);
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

  const range = /^(\d+(?:-[a-z]+)?)(?:\.\.|-)(\d+(?:-[a-z]+)?)$/i.exec(selector);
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
