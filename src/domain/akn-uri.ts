/**
 * @fileoverview Read Akoma Ntoso act URIs and map those naming verified acts and codes to Normattiva URNs.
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

/**
 * Normattiva resolver link for an AKN reference to a verified act. A fragment that opens with an
 * article (`art_9bis`, `art_3-com133-letq`) points the link at that article, inside the code annex
 * that holds it; deeper partitions are dropped. The act alone is linked when the article cannot be
 * placed: no leading article number, a suffix outside the legal vocabulary, or an act that carries
 * several codes and is cited by its own type (see `codeArticleAnnex`).
 */
export function aknReferenceUrl(uri: string): string | undefined {
  const ref = parseAknActUri(uri);
  const act = ref && verifiedAct(ref);
  if (!act) return undefined;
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
