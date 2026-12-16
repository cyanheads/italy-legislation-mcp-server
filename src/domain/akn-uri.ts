/**
 * @fileoverview Read Akoma Ntoso act URIs and map verified Italian acts and EU citations to resolver links.
 * @module domain/akn-uri
 */

import { isoDateSchema, legalSuffixSchema } from './contracts.js';
import {
  ACT_TYPES,
  type ActType,
  actUrn,
  articleUrn,
  codeArticleAnnex,
  findActType,
  findCodeByToken,
  isCodeAct,
  normattivaUrnUrl,
  typeTokenKey,
} from './reference.js';

/** The tokens of `/akn/it/act/<type>/<issuer>/<date>/<number>[/…][#fragment]`, as published. */
export interface AknActUri {
  date: string;
  fragment?: string;
  issuer: string;
  number: string;
  type: string;
}

const actPrefix = '/akn/it/act/';

/** Split an Italian AKN act URI into its tokens; anything else returns undefined. */
export function parseAknActUri(uri: string): AknActUri | undefined {
  if (!uri.startsWith(actPrefix)) return undefined;
  const hash = uri.indexOf('#');
  const path = uri.slice(actPrefix.length, hash === -1 ? undefined : hash);
  const [type, issuer, date, number] = path.split('/', 4);
  if (type === undefined || issuer === undefined || date === undefined || number === undefined) {
    return undefined;
  }
  return {
    type,
    issuer,
    date,
    number,
    ...(hash !== -1 && { fragment: uri.slice(hash + 1) }),
  };
}

/**
 * Act types with a verified URN token, by the issuer and type tokens that name them. Exports spell
 * one type as `LEGGE_COSTITUZIONALE`, `legge.costituzionale` or `leggeCostituzionale`.
 */
const verifiedTypes = new Map<string, ActType>(
  ACT_TYPES.filter((entry) => entry.urn_token).flatMap((entry) => [
    [`stato/${typeTokenKey(entry.label)}`, entry],
    // Exports cite a DPCM by the prime minister's office as issuer and the generic type `decreto`.
    ...(entry.code === 'PCM_DPC' ? [['presidenteconsiglio/decreto', entry] as const] : []),
  ]),
);

interface VerifiedAct {
  /** Annex holding the act's articles, or undefined when the act alone does not settle it. */
  placement: { annex?: number } | undefined;
  urn: string;
}

function verifiedAct(ref: AknActUri): VerifiedAct | undefined {
  const realDate = isoDateSchema.safeParse(ref.date).success || /^(?!0000)\d{4}$/.test(ref.date);
  if (!realDate) return undefined;
  const number = /^\d+$/.test(ref.number) && Number(ref.number) > 0 ? ref.number : undefined;
  const code = findCodeByToken(ref.type);
  if (code) {
    if (!number || !isCodeAct(code, ref.date, number)) return undefined;
    const urn = actUrn(findActType(code.type_code), ref.date, number);
    const { annex } = code;
    return urn ? { urn, placement: annex === undefined ? {} : { annex } } : undefined;
  }
  const type = verifiedTypes.get(`${typeTokenKey(ref.issuer)}/${typeTokenKey(ref.type)}`);
  const urn = actUrn(type, ref.date, number);
  return type && urn
    ? { urn, placement: codeArticleAnnex(type.code, ref.date, ref.number) }
    : undefined;
}

/**
 * Act-level URN:NIR for an act named by a type with a verified URN token or by a code in
 * CODE_ALIASES, dated by a real calendar day or year, with a positive number unless it is the
 * Constitution. A code's date and number must be those of the act that enacts it.
 */
export function aknActUrn(ref: AknActUri): string | undefined {
  return verifiedAct(ref)?.urn;
}

const articleFragment = /^art_(\d+)([a-z]*)(?:-|$)/;
const euYear = /^(?:19[5-9]\d|20\d\d)$/;
const euNumber = /^\d{1,4}$/;
const directiveWord = /\bdirettiv[ae]\b/i;
const nonDirectiveWord = /\b(?:regolament[oi]|decision[ei])\b/i;
const euRegulationMarker = /\(\s*(?:UE|CE|CEE)\s*\)/i;
const whitespace = /^\s$/;
const eurLexBase = 'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:';

function isDigit(value: string, index: number): boolean {
  const code = value.charCodeAt(index);
  return code >= 48 && code <= 57;
}

function isSpace(value: string, index: number): boolean {
  return whitespace.test(value.charAt(index));
}

/** Index of the first `<digits>/<digits>` pair (allowing whitespace around `/`), or -1. */
function indexOfNumberPair(label: string): number {
  let from = 0;
  for (let slash = label.indexOf('/', from); slash !== -1; slash = label.indexOf('/', from)) {
    from = slash + 1;
    while (from < label.length && isSpace(label, from)) from++;
    if (from >= label.length || !isDigit(label, from)) continue;
    let left = slash - 1;
    while (left >= 0 && isSpace(label, left)) left--;
    if (left < 0 || !isDigit(label, left)) continue;
    while (left > 0 && isDigit(label, left - 1)) left--;
    return left;
  }
  return -1;
}

function eurLexCelexUrl(year: string, kind: 'L' | 'R', rawNumber: string): string | undefined {
  if (!euYear.test(year) || !euNumber.test(rawNumber)) return undefined;
  const serial = Number(rawNumber);
  if (serial <= 0) return undefined;
  return `${eurLexBase}3${year}${kind}${String(serial).padStart(4, '0')}`;
}

/**
 * EUR-Lex link for an EU regulation cited by bare four-digit year (1950-2099) and positive 1-4
 * digit number, when the printed label carries `(UE)`, `(CE)`, or `(CEE)`. Pre-2015 four-digit
 * numbers are valid on regulations.
 */
export function euRegulationUrl(year: string, number: string, label?: string): string | undefined {
  if (!label || !euRegulationMarker.test(label)) return undefined;
  return eurLexCelexUrl(year, 'R', number);
}

function euReferenceUrl(ref: AknActUri, label: string | undefined): string | undefined {
  if (!label) return undefined;
  const type = ref.type.toLowerCase();
  if (type === 'regolamento') return euRegulationUrl(ref.date, ref.number, label);
  if (type !== 'direttivaue' || ref.issuer.toLowerCase() !== 'eu') return undefined;
  const url = eurLexCelexUrl(ref.date, 'L', ref.number);
  // Pre-2015 directive entries with numbers >= 1950 are swapped year/number pairs in Normattiva exports.
  if (!url || (Number(ref.date) < 2015 && Number(ref.number) >= 1950)) return undefined;
  const pair = indexOfNumberPair(label);
  const head = pair === -1 ? label : label.slice(0, pair);
  return directiveWord.test(head) && !nonDirectiveWord.test(head) ? url : undefined;
}

/**
 * Resolver link for an AKN reference to a verified Italian act or, when `label` confirms the
 * instrument, an EU directive or regulation on EUR-Lex. For Italian acts, a fragment opening with
 * an article (`art_9bis`, `art_3-com133-letq`) points at that article inside the code annex that
 * holds it; deeper partitions are dropped, and unplaceable articles link the act alone. EU
 * references drop fragments and link the act-level CELEX entry; `aknActUrn` remains restricted to
 * verified Italian acts.
 */
export function aknReferenceUrl(uri: string, label?: string): string | undefined {
  const ref = parseAknActUri(uri);
  if (!ref) return undefined;
  const act = verifiedAct(ref);
  if (!act) return euReferenceUrl(ref, label);
  const [, article, rawSuffix] = articleFragment.exec(ref.fragment ?? '') ?? [];
  const suffix = rawSuffix ? legalSuffixSchema.safeParse(rawSuffix) : undefined;
  if (!article || suffix?.success === false || !act.placement) return normattivaUrnUrl(act.urn);
  return normattivaUrnUrl(
    articleUrn(act.urn, {
      article,
      ...(suffix?.data && { suffix: suffix.data }),
      ...act.placement,
    }),
  );
}
