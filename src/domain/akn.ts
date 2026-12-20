/**
 * @fileoverview Parse Normattiva's Akoma Ntoso export into legal text and provenance.
 * @module domain/akn
 */

import { type AknBill, type AknVersion, readLifecycle } from './akn-lifecycle.js';
import {
  AKN_NAMESPACE,
  attr,
  child,
  children,
  plainText,
  readAknXml,
  unsafeXml,
  type XmlElement,
} from './akn-xml.js';
import { type ActCoordinates, actCoordinatesSchema, isoDateSchema } from './contracts.js';
import { markupElement, markupText } from './legal-markup.js';
import {
  type LegalKind,
  type LegalNode,
  legalLabel,
  splitAttachmentArticle,
} from './legal-text.js';

/** Verified work and expression metadata, with complete ordered content. */
export interface AknDocument {
  bills: AknBill[];
  expression_date: string;
  expression_mode?: 'original' | 'consolidated';
  identity: ActCoordinates & {
    numero_gu?: string;
    urn?: string;
    eli?: string;
    enacted_on?: string;
    title?: string;
  };
  tree: LegalNode;
  /**
   * Present when the export is the original publication with no amendment: an undated `/ORIGINAL`
   * ELI on the work alone, no ELI on the expression, and a lifecycle holding only the event dated
   * on the Gazzetta Ufficiale publication day.
   */
  unamended_original?: true;
  versions: AknVersion[];
}

const structural = new Map<string, LegalKind>([
  ['preface', 'preface'],
  ['preamble', 'preamble'],
  ['book', 'book'],
  ['part', 'part'],
  ['title', 'title'],
  ['chapter', 'chapter'],
  ['section', 'section'],
  ['subsection', 'subsection'],
  ['division', 'division'],
  ['hcontainer', 'division'],
  ['article', 'article'],
  ['paragraph', 'comma'],
  ['subparagraph', 'letter'],
  ['point', 'letter'],
  ['subpoint', 'letter'],
  ['attachment', 'annex'],
  ['conclusions', 'conclusions'],
]);

const defaultLabels = new Map<LegalKind, string>([
  ['preface', 'Intestazione'],
  ['preamble', 'Preambolo'],
  ['conclusions', 'Conclusioni'],
]);

function label(node: XmlElement | undefined): string {
  return plainText(node).replace(/\s+/g, ' ').trim();
}

function markup(node: XmlElement, text: string): string {
  const read = (key: string) => attr(node, key) ?? '';
  return markupElement(node.tag.local, text, {
    href: read('href'),
    src: read('src'),
    alt: read('alt') || read('src'),
    rowspan: read('rowspan'),
    colspan: read('colspan'),
  });
}

function project(node: XmlElement | string): (LegalNode | string)[] {
  if (typeof node === 'string') return [markupText(node)];
  const core = node.tag.uri === AKN_NAMESPACE;
  if (core && node.tag.local === 'meta') return [];
  const kind = core ? structural.get(node.tag.local) : undefined;
  if (kind) {
    const num = child(node, 'num');
    const headingNode = child(node, 'heading');
    const id = attr(node, 'eId');
    let printed = label(num);
    if (kind === 'annex') {
      const annexNumber = /(?:^|_)(?:att|attachment|annex)_(\d+)(?:_|$)/i.exec(id ?? '')?.[1];
      const rawName = attr(node, 'name')?.trim() || attr(child(node, 'doc'), 'name')?.trim();
      const annexName = rawName?.replace(/^Allegato-(?=\S)/i, 'Allegato ');
      printed ||= (annexNumber && `Allegato ${annexNumber}`) || annexName || 'Allegato';
    }
    const heading = label(headingNode);
    const placeholder = kind === 'chapter' && printed === '-';
    if (placeholder) printed = heading || id || kind;
    const headingMarkdown = headingNode
      ? headingNode.children.flatMap(project).join('').trim()
      : undefined;
    const content = node.children
      .filter((part) => part !== num && part !== headingNode)
      .flatMap(project);
    if (!printed && (kind === 'comma' || kind === 'letter')) {
      const number = legalLabel(kind, label(node));
      if (number) {
        printed = number + (kind === 'letter' ? ')' : '.');
        return [
          {
            kind,
            label: printed,
            labelInText: true,
            ...(id && { id }),
            ...(heading && { heading }),
            ...(headingMarkdown && { headingMarkdown }),
            children: content,
          },
        ];
      }
    }
    return [
      {
        kind,
        label: printed || defaultLabels.get(kind) || '',
        ...(placeholder && { placeholder: true }),
        ...(id && { id }),
        ...(heading && { heading }),
        ...(headingMarkdown && { headingMarkdown }),
        children: content,
      },
    ];
  }
  const content = node.children.flatMap(project);
  if (content.some((item) => typeof item !== 'string')) return content;
  return [markup(node, content.join(''))];
}

function parseIdentity(
  meta: XmlElement,
  act: XmlElement,
): Pick<AknDocument, 'identity' | 'expression_date' | 'expression_mode'> & {
  workOnlyOriginal: boolean;
} {
  const identification = child(meta, 'identification');
  const work = child(identification, 'FRBRWork');
  const expression = child(identification, 'FRBRExpression');
  const publication = child(meta, 'publication');
  const alias = (parent: XmlElement | undefined, name: string) =>
    attr(
      children(parent, 'FRBRalias').find((node) => attr(node, 'name')?.toLowerCase() === name),
      'value',
    );
  const urnAlias = alias(work, 'urn:nir') ?? alias(expression, 'urn:nir');
  const urn = urnAlias && /^urn:nir:/i.test(urnAlias) ? urnAlias : undefined;
  const eliPattern =
    /^(?:https?:\/\/(?:www\.)?normattiva\.it\/)?\/?eli\/id\/(\d{4})\/(\d{2})\/(\d{2})\/([a-z\d]+)(?:\/(CONSOLIDATED|ORIGINAL)(?:\/(\d{8}))?)?\/?$/i;
  const workEli = alias(work, 'eli');
  const expressionEli = alias(expression, 'eli');
  const workPath = workEli && eliPattern.exec(workEli);
  const expressionPath = expressionEli && eliPattern.exec(expressionEli);
  const path = expressionPath ?? workPath;
  if (
    (workEli && !workPath) ||
    (expressionEli && !expressionPath) ||
    (workPath &&
      expressionPath &&
      workPath.slice(1, 5).join('/').toUpperCase() !==
        expressionPath.slice(1, 5).join('/').toUpperCase())
  ) {
    throw unsafeXml();
  }
  const [, year, month, day, codice_redazionale, eliForm, eliDate] = path ?? [];
  const data_gu = year && month && day ? [year, month, day].join('-') : undefined;
  const coordinates = actCoordinatesSchema.safeParse({ codice_redazionale, data_gu });
  const expressionDate = isoDateSchema.safeParse(attr(child(expression, 'FRBRdate'), 'date'));
  const workDate = isoDateSchema.safeParse(attr(child(work, 'FRBRdate'), 'date'));
  const publicationDate = attr(publication, 'date');
  if (
    !coordinates.success ||
    !expressionDate.success ||
    (publicationDate && publicationDate !== coordinates.data.data_gu)
  )
    throw unsafeXml();
  let expression_date = expressionDate.data;
  if (eliDate) {
    if (eliForm?.toUpperCase() !== 'CONSOLIDATED') throw unsafeXml();
    const consolidation = isoDateSchema.safeParse(
      eliDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
    );
    if (!consolidation.success) throw unsafeXml();
    if (consolidation.data !== expression_date) {
      // Some current exports keep the original effective date on FRBRExpression and date only the work ELI.
      if (expressionEli || consolidation.data < expression_date) throw unsafeXml();
      expression_date = consolidation.data;
    }
  }
  const numero_gu = attr(publication, 'number');
  const title = children(child(act, 'preface'), 'p')
    .map((paragraph) => label(child(paragraph, 'docTitle')))
    .find(Boolean);
  const eli = `https://www.normattiva.it/eli/id/${coordinates.data.data_gu.replaceAll('-', '/')}/${coordinates.data.codice_redazionale}${eliForm ? `/${eliForm.toUpperCase()}` : ''}`;
  const expressionForm = expressionPath?.[5]?.toUpperCase();
  const expression_mode =
    expressionForm === 'ORIGINAL'
      ? 'original'
      : expressionForm === 'CONSOLIDATED'
        ? 'consolidated'
        : undefined;
  return {
    identity: {
      ...coordinates.data,
      ...(numero_gu && { numero_gu }),
      ...(urn && { urn }),
      eli,
      ...(workDate.success && { enacted_on: workDate.data }),
      ...(title && { title }),
    },
    expression_date,
    ...(expression_mode && { expression_mode }),
    // A dated non-consolidated ELI was rejected above, so this `/ORIGINAL` is undated.
    workOnlyOriginal: !expressionEli && workPath?.[5]?.toUpperCase() === 'ORIGINAL',
  };
}

interface GroupTrie {
  children?: Map<string, GroupTrie>;
  group?: LegalNode;
}

const whitespaceChar = /\s/;

function buildGroupTrie(groups: Map<string, LegalNode>): GroupTrie {
  const root: GroupTrie = {};
  for (const [prefix, group] of groups) {
    let node = root;
    for (let i = 0; i < prefix.length; i++) {
      const ch = prefix[i] ?? '';
      let next = node.children?.get(ch);
      if (!next) {
        next = {};
        if (!node.children) node.children = new Map();
        node.children.set(ch, next);
      }
      node = next;
    }
    node.group = group;
  }
  return root;
}

/**
 * Find the longest group prefix followed by optional spaces, `-`, and at least one non-space
 * character. Because every prefix is trimmed, `node.group` is only reached on non-space
 * characters, so whitespace runs are scanned at most once across the label.
 */
function findContinuationGroup(label: string, root: GroupTrie): LegalNode | undefined {
  let lastNonSpace = label.length - 1;
  while (lastNonSpace >= 0 && whitespaceChar.test(label[lastNonSpace] ?? '')) lastNonSpace--;
  if (lastNonSpace <= 0) return undefined;
  let node: GroupTrie | undefined = root;
  let matched: LegalNode | undefined;
  for (let i = 0; i < lastNonSpace; i++) {
    node = node.children?.get(label[i] ?? '');
    if (!node) break;
    if (!node.group) continue;
    let j = i + 1;
    while (j < lastNonSpace && whitespaceChar.test(label[j] ?? '')) j++;
    if (j < lastNonSpace && label[j] === '-') matched = node.group;
  }
  return matched;
}

/**
 * Group per-article `<attachment>` siblings sharing an exact prefix under one synthetic `annex`
 * node at its first-seen position, preserving each article's original label and attaching
 * hyphen-separated non-article continuations to their longest matching group name.
 */
function groupAttachments(items: (LegalNode | string)[]): (LegalNode | string)[] {
  const groups = new Map<string, LegalNode>();
  const itemGroups = new Map<LegalNode, LegalNode>();
  for (const item of items) {
    if (typeof item === 'string' || item.kind !== 'annex') continue;
    const split = splitAttachmentArticle(item.label);
    if (!split) continue;
    let group = groups.get(split.prefix);
    if (!group) {
      group = { kind: 'annex', label: split.prefix, children: [] };
      groups.set(split.prefix, group);
    }
    itemGroups.set(item, group);
  }
  if (groups.size === 0) return items;
  const groupTrie = buildGroupTrie(groups);
  const output: (LegalNode | string)[] = [];
  const emitted = new Set<LegalNode>();
  for (const item of items) {
    if (typeof item === 'string' || item.kind !== 'annex') {
      output.push(item);
      continue;
    }
    const group = itemGroups.get(item);
    if (group) {
      if (!emitted.has(group)) {
        emitted.add(group);
        output.push(group);
      }
      group.children.push({ ...item, kind: 'article' });
      continue;
    }
    const continuation = findContinuationGroup(item.label, groupTrie);
    if (continuation) {
      continuation.children.push(item);
      continue;
    }
    output.push(item);
  }
  return output;
}

/** Read a single act expression with verified GU coordinates and all published content. */
export function parseAkn(xml: string): AknDocument {
  const root = readAknXml(xml);
  const acts = children(root, 'act');
  const act = acts[0];
  const meta = child(act, 'meta');
  if (!act || !meta || acts.length !== 1 || !child(act, 'body')) throw unsafeXml();
  const { workOnlyOriginal, ...identity } = parseIdentity(meta, act);
  const { versions, bills } = readLifecycle(meta);
  const unamended =
    workOnlyOriginal &&
    versions.length === 1 &&
    versions[0]?.valid_from === identity.identity.data_gu;
  const tree: LegalNode = {
    kind: 'document',
    label: '',
    children: groupAttachments(act.children.flatMap(project)),
  };
  return { ...identity, ...(unamended && { unamended_original: true }), tree, versions, bills };
}
