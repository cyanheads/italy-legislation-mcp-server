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
import { type LegalKind, type LegalNode, legalLabel } from './legal-text.js';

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
      printed ||= attr(node, 'name') || (annexNumber && `Allegato ${annexNumber}`) || 'Allegato';
    }
    const heading = label(headingNode);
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
): Pick<AknDocument, 'identity' | 'expression_date' | 'expression_mode'> {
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
    const consolidation = isoDateSchema.safeParse(
      eliDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
    );
    if (!consolidation.success) throw unsafeXml();
    if (consolidation.data !== expression_date) {
      // Some current exports keep the original effective date on FRBRExpression and date only the work ELI.
      if (
        expressionEli ||
        eliForm?.toUpperCase() !== 'CONSOLIDATED' ||
        consolidation.data < expression_date
      )
        throw unsafeXml();
      expression_date = consolidation.data;
    }
  }
  const numero_gu = attr(publication, 'number');
  const title = children(child(act, 'preface'), 'p')
    .map((paragraph) => label(child(paragraph, 'docTitle')))
    .find(Boolean);
  const eli = `https://www.normattiva.it/eli/id/${coordinates.data.data_gu.replaceAll('-', '/')}/${coordinates.data.codice_redazionale}${eliForm ? `/${eliForm.toUpperCase()}` : ''}`;
  const expression_mode =
    eliForm?.toUpperCase() === 'ORIGINAL'
      ? 'original'
      : eliForm?.toUpperCase() === 'CONSOLIDATED'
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
  };
}

/** Read a single act expression with verified GU coordinates and all published content. */
export function parseAkn(xml: string): AknDocument {
  const root = readAknXml(xml);
  const acts = children(root, 'act');
  const act = acts[0];
  const meta = child(act, 'meta');
  if (!act || !meta || acts.length !== 1 || !child(act, 'body')) throw unsafeXml();
  const identity = parseIdentity(meta, act);
  const { versions, bills } = readLifecycle(meta);
  const tree: LegalNode = { kind: 'document', label: '', children: act.children.flatMap(project) };
  return { ...identity, tree, versions, bills };
}
