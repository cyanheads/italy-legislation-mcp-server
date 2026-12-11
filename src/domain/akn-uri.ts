/**
 * @fileoverview Read Akoma Ntoso act URIs and map those naming verified state acts to Normattiva URNs.
 * @module domain/akn-uri
 */

import { isoDateSchema, legalSuffixSchema } from './contracts.js';
import {
  ACT_TYPES,
  type ActType,
  actUrn,
  articleUrn,
  normattivaUrnUrl,
  resolverArticleAnnex,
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

/** Exports spell one type as `LEGGE_COSTITUZIONALE`, `legge.costituzionale` or `leggeCostituzionale`. */
function typeKey(value: string): string {
  return value.toLowerCase().replace(/[\s._-]+/g, '');
}

const verifiedTypes = new Map<string, ActType>(
  ACT_TYPES.filter((entry) => entry.urn_token).map((entry) => [typeKey(entry.label), entry]),
);

function verifiedAct(ref: AknActUri): { type: ActType; urn: string } | undefined {
  if (ref.issuer.toLowerCase() !== 'stato') return undefined;
  const type = verifiedTypes.get(typeKey(ref.type));
  const realDate = isoDateSchema.safeParse(ref.date).success || /^(?!0000)\d{4}$/.test(ref.date);
  if (!type || !realDate) return undefined;
  const positive = /^\d+$/.test(ref.number) && Number(ref.number) > 0 ? ref.number : undefined;
  const urn = actUrn(type, ref.date, positive);
  return urn ? { type, urn } : undefined;
}

/**
 * Act-level URN:NIR for a state act (`stato` issuer) of a type with a verified URN token, dated by a
 * real calendar day or year, with a positive number unless it is the Constitution.
 */
export function aknActUrn(ref: AknActUri): string | undefined {
  return verifiedAct(ref)?.urn;
}

const articleFragment = /^art_(\d+)([a-z]*)(?:-|$)/;

/**
 * Normattiva resolver link for an AKN reference to a verified state act. A fragment that opens with
 * an article (`art_9bis`, `art_3-com133-letq`) points the link at that article, inside the code
 * annex that holds it; deeper partitions are dropped. The act alone is linked when the article
 * cannot be placed: no leading article number, a suffix outside the legal vocabulary, or no annex
 * the resolver opens (see `resolverArticleAnnex`).
 */
export function aknReferenceUrl(uri: string): string | undefined {
  const ref = parseAknActUri(uri);
  const act = ref && verifiedAct(ref);
  if (!act) return undefined;
  const [, article, rawSuffix] = articleFragment.exec(ref.fragment ?? '') ?? [];
  const suffix = rawSuffix ? legalSuffixSchema.safeParse(rawSuffix) : undefined;
  const placement = resolverArticleAnnex(act.type.code, ref.date, ref.number);
  if (!article || suffix?.success === false || !placement) return normattivaUrnUrl(act.urn);
  return normattivaUrnUrl(
    articleUrn(act.urn, { article, ...(suffix?.data && { suffix: suffix.data }), ...placement }),
  );
}
