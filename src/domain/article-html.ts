/**
 * @fileoverview Parse Normattiva article HTML without executing or fetching markup.
 * @module domain/article-html
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { type DefaultTreeAdapterTypes, parseFragment } from 'parse5';
import { LEGAL_SUFFIX_ORDINAL } from './contracts.js';
import { markupElement, markupText } from './legal-markup.js';
import { type LegalNode, legalLabel, printedAnnexPattern } from './legal-text.js';

type HtmlNode = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;

const maxHtmlBytes = 4 * 1024 * 1024;
const maxHtmlDepth = 256;
const maxHtmlNodes = 50_000;
const ignoredTags = new Set(['script', 'style', 'template']);

const noArticleErrors = new WeakSet<McpError>();
const unarticledAnnexLabels = new WeakMap<LegalNode, string>();

/** Whether an error from `parseArticleHtml` signals markup with no recognized article or annex. */
export function isNoArticleHtmlError(error: unknown): boolean {
  return error instanceof McpError && noArticleErrors.has(error);
}

/** Printed heading of an unarticled `attachment-just-text` annex returned by `parseArticleHtml`. */
export function unarticledAnnexLabel(tree: LegalNode): string | undefined {
  return unarticledAnnexLabels.get(tree);
}

function invalidArticle(message: string): McpError {
  return new McpError(JsonRpcErrorCode.SerializationError, message, {
    reason: 'unexpected_upstream_response',
  });
}

function validateTree(nodes: HtmlNode[]): void {
  const pending = [{ nodes, depth: 1 }];
  let count = nodes.length;
  while (pending.length) {
    const scope = pending.pop();
    if (!scope) break;
    if (scope.depth > maxHtmlDepth || count > maxHtmlNodes) {
      throw invalidArticle('Normattiva article markup exceeds the supported structure limits.');
    }
    for (const node of scope.nodes) {
      if (!isElement(node)) continue;
      const content = 'content' in node ? node.content.childNodes : node.childNodes;
      if (!content.length) continue;
      count += content.length;
      pending.push({ nodes: content, depth: scope.depth + 1 });
    }
  }
}

function isElement(node: HtmlNode): node is Element {
  return 'tagName' in node;
}

function hasClass(node: Element, name: string): boolean {
  return (
    node.attrs
      .find((attr) => attr.name === 'class')
      ?.value.split(/\s+/)
      .includes(name) ?? false
  );
}

function plain(node: HtmlNode): string {
  if ('value' in node) return node.value;
  return isElement(node) ? node.childNodes.map(plain).join('') : '';
}

function textOf(node: Element): string {
  return plain(node).replace(/\s+/g, ' ').trim();
}

function idOf(node: Element): string | undefined {
  return node.attrs.find((attr) => attr.name === 'id' || attr.name === 'eid')?.value;
}

function nested(node: HtmlNode): (LegalNode | string)[] {
  if ('value' in node) return [markupText(node.value)];
  if (!isElement(node) || ignoredTags.has(node.tagName)) return [];
  const kind = hasClass(node, 'art-comma-div-akn')
    ? 'comma'
    : ['art-lettera-div-akn', 'art-letter-div-akn', 'art-point-div-akn', 'point-akn'].some((name) =>
          hasClass(node, name),
        )
      ? 'letter'
      : undefined;
  if (kind) {
    const markers =
      kind === 'comma' ? ['comma-num-akn'] : ['lettera-num-akn', 'letter-num-akn', 'point-num-akn'];
    const marker = node.childNodes.find(
      (child) => isElement(child) && markers.some((name) => hasClass(child, name)),
    );
    const headingNode = node.childNodes.find(
      (child) =>
        isElement(child) &&
        [`${kind}-heading-akn`, 'point-heading-akn'].some((name) => hasClass(child, name)),
    );
    const children = expand(
      node.childNodes.filter((child) => child !== marker && child !== headingNode),
    );
    const printed = children.find(
      (child): child is string => typeof child === 'string' && child.trim().length > 0,
    );
    const inferred = printed && legalLabel(kind, printed);
    const label = marker
      ? plain(marker).trim()
      : inferred
        ? inferred + (kind === 'comma' ? '.' : ')')
        : '';
    const id = idOf(node);
    const heading = headingNode ? plain(headingNode).trim() : undefined;
    return [
      {
        kind,
        label,
        ...(id && { id }),
        ...(heading && { heading }),
        ...(!marker && inferred && { labelInText: true }),
        children,
      },
    ];
  }
  if (hasClass(node, 'pointedList-rest-akn')) {
    const children = expand(node.childNodes);
    const printed = children.find(
      (child): child is string => typeof child === 'string' && child.trim().length > 0,
    );
    const inferred = printed && legalLabel('letter', printed);
    if (!inferred) return children;
    const id = idOf(node);
    return [
      {
        kind: 'letter',
        label: `${inferred})`,
        labelInText: true,
        ...(id && { id }),
        children,
      },
    ];
  }
  const children = expand(node.childNodes);
  const attributes = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
  const rendered: (LegalNode | string)[] = [];
  let text = '';
  for (const child of children) {
    if (typeof child === 'string') {
      text += child;
    } else {
      if (text) rendered.push(markupElement(node.tagName, text, attributes));
      rendered.push(child);
      text = '';
    }
  }
  if (text || rendered.length === 0) rendered.push(markupElement(node.tagName, text, attributes));
  return rendered;
}

function expand(nodes: HtmlNode[]): (LegalNode | string)[] {
  return nodes.flatMap((node): (LegalNode | string)[] => {
    if (
      isElement(node) &&
      [
        'art-commi-div-akn',
        'art-lettere-div-akn',
        'art-letters-div-akn',
        'art-points-div-akn',
        'art_text_in_comma',
        'art_text_in_lettera',
      ].some((name) => hasClass(node, name))
    ) {
      return expand(node.childNodes);
    }
    // A wrapper without formatting may nest points or commi at any depth.
    if (
      isElement(node) &&
      ['div', 'span', 'ul', 'ol'].includes(node.tagName) &&
      !node.attrs.some(
        ({ name, value }) =>
          name === 'class' &&
          /\bart-(?:comma|lettera?|point)-div-akn\b|\bpoint-akn\b|\bpointedList-rest-akn\b/.test(
            value,
          ),
      )
    ) {
      return expand(node.childNodes);
    }
    return nested(node);
  });
}

const dottedComma = /^(?:\(\(\s*)?\d+(?:\s*-\s*[a-z]+(?:\s*-\s*[a-z]+)?)?\.(?=\s|$)/i;
const commaSuffixTail = /^[a-z]+(?:[- ][a-z]+)*$/;

interface ParsedCommaLabel {
  base: number;
  rawBase: string;
  suffixRank?: number;
}

function parseCommaLabel(label: string): ParsedCommaLabel | undefined {
  const dash = label.indexOf('-');
  const rawBase = dash < 0 ? label : label.slice(0, dash);
  if (!/^\d+$/.test(rawBase)) return undefined;
  const base = Number(rawBase);
  if (dash < 0) return { base, rawBase };
  const rawSuffix = label.slice(dash + 1);
  if (!commaSuffixTail.test(rawSuffix)) return undefined;
  const rank = LEGAL_SUFFIX_ORDINAL.get(rawSuffix.replace(/[- ]/g, ''));
  return rank === undefined ? undefined : { base, rawBase, suffixRank: rank };
}

function isContiguousCommi(labels: string[]): boolean {
  let previous: ParsedCommaLabel | undefined;
  for (const label of labels) {
    const current = parseCommaLabel(label);
    if (!current) return false;
    if (!previous) {
      if (
        (current.rawBase !== '01' && current.rawBase !== '1') ||
        current.suffixRank !== undefined
      ) {
        return false;
      }
      previous = current;
      continue;
    }
    const sameBaseNextSuffix =
      current.rawBase === previous.rawBase &&
      current.suffixRank !== undefined &&
      (previous.suffixRank === undefined || current.suffixRank > previous.suffixRank);
    const nextLeadingZero =
      previous.rawBase.startsWith('0') &&
      current.suffixRank === undefined &&
      (current.rawBase === `0${previous.base + 1}` || current.rawBase === '1');
    const nextInteger =
      !previous.rawBase.startsWith('0') &&
      !current.rawBase.startsWith('0') &&
      current.suffixRank === undefined &&
      current.base === previous.base + 1;
    if (!sameBaseNextSuffix && !nextLeadingZero && !nextInteger) return false;
    previous = current;
  }
  return true;
}

function attachmentText(node: HtmlNode): string {
  if ('value' in node)
    return node.value
      .split(/\r\n?|\n/)
      .map(markupText)
      .join('\n');
  if (!isElement(node) || ignoredTags.has(node.tagName)) return '';
  return markupElement(
    node.tagName,
    node.childNodes.map(attachmentText).join(''),
    Object.fromEntries(node.attrs.map(({ name, value }) => [name, value])),
  );
}

function justText(node: HtmlNode): string {
  if ('value' in node) return markupText(node.value);
  if (!isElement(node) || ignoredTags.has(node.tagName)) return '';
  return markupElement(
    node.tagName,
    node.childNodes.map(justText).join(''),
    Object.fromEntries(node.attrs.map(({ name, value }) => [name, value])),
  );
}

/** Parse <br>-separated commi and nested letters in art-just-text-akn without splitting on raw HTML newlines. */
function plainArticleText(node: Element): (LegalNode | string)[] {
  const lines = node.childNodes.map(justText).join('').split('\n');
  const parts: (LegalNode | string)[] = [];
  const commaLabels: string[] = [];
  let comma: LegalNode | undefined;
  let letter: LegalNode | undefined;
  let guillemetDepth = 0;
  let curlyDepth = 0;
  let asciiQuoteOpen = false;
  let unbalancedQuotes = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (guillemetDepth === 0 && curlyDepth === 0 && !asciiQuoteOpen) {
      const commaNumber = dottedComma.test(line) ? legalLabel('comma', line) : undefined;
      const letterNumber = !commaNumber && comma ? legalLabel('letter', line) : undefined;
      if (commaNumber) {
        comma = { kind: 'comma', label: `${commaNumber}.`, labelInText: true, children: [] };
        parts.push(comma);
        commaLabels.push(commaNumber);
        letter = undefined;
      } else if (comma && letterNumber) {
        letter = { kind: 'letter', label: `${letterNumber})`, labelInText: true, children: [] };
        comma.children.push(letter);
      }
    }
    (letter?.children ?? comma?.children ?? parts).push(`${line}\n`);
    for (const ch of line) {
      if (ch === '«') guillemetDepth++;
      else if (ch === '»') {
        if (guillemetDepth > 0) guillemetDepth--;
        else unbalancedQuotes = true;
      } else if (ch === '“') curlyDepth++;
      else if (ch === '”') {
        if (curlyDepth > 0) curlyDepth--;
        else unbalancedQuotes = true;
      } else if (ch === '"') {
        asciiQuoteOpen = !asciiQuoteOpen;
      }
    }
  }
  if (
    commaLabels.length > 0 &&
    (unbalancedQuotes ||
      guillemetDepth !== 0 ||
      curlyDepth !== 0 ||
      asciiQuoteOpen ||
      !isContiguousCommi(commaLabels))
  ) {
    return lines.map((raw) => `${raw.trim()}\n`);
  }
  return parts;
}

/** Preserve source line boundaries, and use only explicit numbered lines as selectors. */
function plainAttachment(node: Element): (LegalNode | string)[] {
  const lines = node.childNodes.map(attachmentText).join('').split('\n');
  const parts: (LegalNode | string)[] = [];
  let article: LegalNode | undefined;
  let comma: LegalNode | undefined;
  let letter: LegalNode | undefined;
  let canReadHeading = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (legalLabel('article', line)) {
      article = { kind: 'article', label: line, children: [] };
      parts.push(article);
      comma = undefined;
      letter = undefined;
      canReadHeading = true;
      continue;
    }
    if (article && canReadHeading && /^\([^()].*\)\.?$/.test(line)) {
      article.heading = line;
      canReadHeading = false;
      continue;
    }
    if (line) canReadHeading = false;
    const commaNumber = article && dottedComma.test(line) ? legalLabel('comma', line) : undefined;
    const letterNumber = comma && legalLabel('letter', line);
    if (article && commaNumber) {
      comma = { kind: 'comma', label: `${commaNumber}.`, labelInText: true, children: [] };
      article.children.push(comma);
      letter = undefined;
    } else if (comma && letterNumber) {
      letter = { kind: 'letter', label: `${letterNumber})`, labelInText: true, children: [] };
      comma.children.push(letter);
    }
    (letter?.children ?? comma?.children ?? article?.children ?? parts).push(`${line}\n`);
  }
  return parts;
}

function* htmlFlow(nodes: HtmlNode[]): Generator<HtmlNode> {
  for (const node of nodes) {
    if (
      isElement(node) &&
      (hasClass(node, 'bodyTesto') ||
        hasClass(node, 'article-akn') ||
        hasClass(node, 'article-div-akn'))
    ) {
      yield* htmlFlow(node.childNodes);
    } else {
      yield node;
    }
  }
}

const annexIndexHeading = /^allegato\s+(.*)$/i;
const annexIndexRef =
  /^(?:[IVXLCDM]+|\d+|[A-Z])(?:(?:\.|\s+)\d+(?:-[a-zA-Z]+(?:-[a-zA-Z]+)?)?|-[a-zA-Z]+(?:-[a-zA-Z]+)?(?:\.\d+)?)?\.?$/;

function isAnnexListIndex(parts: readonly string[]): boolean {
  let started = false;
  let entries = 0;
  let titleLines = 0;
  for (const raw of parts.join('').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (!started) {
      if (!/^indice\s+allegati$/i.test(line)) return false;
      started = true;
      continue;
    }
    const heading = annexIndexHeading.exec(line);
    if (heading?.[1] !== undefined && annexIndexRef.test(heading[1])) {
      entries += 1;
      titleLines = 0;
      continue;
    }
    if (entries === 0 || titleLines >= 3) return false;
    titleLines += 1;
  }
  return entries >= 2;
}

/**
 * Recognize a publication's annex index and distinguish its titles from legal article text. The
 * index takes an attachment position of its own, so its printed entries need not include that number.
 */
export function isAttachmentIndex(tree: LegalNode): boolean {
  const textOnly = tree.children.filter((child): child is string => typeof child === 'string');
  if (textOnly.length === tree.children.length) return isAnnexListIndex(textOnly);
  const firstTitle = tree.children.findIndex((child) => typeof child !== 'string');
  const lines = tree.children
    .slice(0, firstTitle)
    .join('')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const summary = lines.indexOf('INDICE SOMMARIO');
  if (lines[0] !== 'INDICE GENERALE' || summary < 0) return false;
  const entries = new Map(
    lines.slice(1, summary).flatMap((line) => {
      const match = /^allegato\s+(\d+)\s+-\s+(\S.*)/i.exec(line);
      return match?.[2] ? [[Number(match[1]), match[2]] as const] : [];
    }),
  );
  if (entries.size < 2) return false;
  const annexTitles = new Set(entries.values());
  const indexLine = (line: string, previous?: string) => {
    const text = line.trim();
    return (
      !text ||
      annexTitles.has(text) ||
      /^INDICE SISTEMATICO$/.test(text) ||
      /^ALLEGATO\s+\d+$/.test(text) ||
      /^LIBRO\s+[A-Z]+$/.test(text) ||
      /^(?:Titolo|Capo|Sezione)\s+[IVXLCDM]+\s+-\s+\S/i.test(text) ||
      /^\[Art\.\s+\d\S*\s+-\s+\S/i.test(text) ||
      (previous !== undefined &&
        /^LIBRO\s+[A-Z]+$/.test(previous.trim()) &&
        /^[\p{Lu}\s]+$/u.test(text))
    );
  };
  const indexLines = (text: string) => {
    const group = text.split('\n').filter((line) => line.trim());
    return group.every((line, index) => indexLine(line, group[index - 1]));
  };
  return (
    indexLines(lines.slice(summary + 1).join('\n')) &&
    tree.children
      .slice(firstTitle)
      .every(
        (child) =>
          (typeof child === 'string' && indexLines(child)) ||
          (typeof child !== 'string' &&
            child.kind === 'article' &&
            !child.heading &&
            /^art\.\s+\d\S*\s+-\s+\S/i.test(child.label) &&
            child.children.every((part) => typeof part === 'string') &&
            indexLines(child.children.join(''))),
      )
  );
}

/** Parse the article fragment, with preamble and any plain attachment represented separately. */
export function parseArticleHtml(html: string): LegalNode {
  if (Buffer.byteLength(html, 'utf8') > maxHtmlBytes) {
    throw invalidArticle('Normattiva article markup exceeds the supported size.');
  }
  const { childNodes } = parseFragment(html);
  validateTree(childNodes);
  const tree: LegalNode = { kind: 'document', label: '', children: [] };
  let section = tree;
  let hasArticle = false;
  let attachmentLabel: string | undefined;
  for (const node of htmlFlow(childNodes)) {
    if (isElement(node)) {
      const id = idOf(node);
      if (hasClass(node, 'article-num-akn') && legalLabel('article', textOf(node))) {
        section = { kind: 'article', label: textOf(node), ...(id && { id }), children: [] };
        tree.children.push(section);
        hasArticle = true;
        continue;
      }
      if (hasClass(node, 'article-heading-akn') && section.kind === 'article') {
        const heading = textOf(node);
        if (heading) {
          section.heading = heading;
          section.headingMarkdown = nested(node)
            .filter((part): part is string => typeof part === 'string')
            .join('')
            .trim();
        }
        continue;
      }
      if (hasClass(node, 'preamble-title-akn')) {
        section = {
          kind: 'preamble',
          label: textOf(node) || 'Preambolo',
          ...(id && { id }),
          children: [],
        };
        continue;
      }
      if (hasClass(node, 'preamble-end-akn')) {
        // Normattiva emits empty preamble sentinels for ordinary articles.
        if (
          section.kind === 'preamble' &&
          section.children.some((part) => typeof part !== 'string' || part.trim())
        ) {
          tree.children.push(section);
        }
        section = tree;
        continue;
      }
      if (hasClass(node, 'art-just-text-akn') && section.kind === 'article') {
        section.children.push(...plainArticleText(node));
        continue;
      }
      if (hasClass(node, 'attachment-just-text')) {
        const parts = plainAttachment(node);
        const firstLine = parts.find((part) => typeof part !== 'string' || part.trim());
        const firstText = typeof firstLine === 'string' ? firstLine.trim() : undefined;
        if (!attachmentLabel && firstText) attachmentLabel = firstText;
        if (firstText && printedAnnexPattern.exec(firstText)?.[0] === firstText)
          tree.children.push({
            kind: 'annex',
            label: firstText,
            labelInText: true,
            children: parts,
          });
        else tree.children.push(...parts);
        hasArticle ||= parts.some((part) => typeof part !== 'string' && part.kind === 'article');
        continue;
      }
    }
    section.children.push(...expand([node]));
  }
  if (!hasArticle) {
    if (attachmentLabel) {
      if (!isAttachmentIndex(tree)) unarticledAnnexLabels.set(tree, attachmentLabel);
      return tree;
    }
    if (tree.children.some((node) => typeof node !== 'string' && node.kind === 'preamble')) {
      return tree;
    }
    const error = invalidArticle('Normattiva returned unrecognized article HTML.');
    noArticleErrors.add(error);
    throw error;
  }
  return tree;
}
