/** src/domain/citations.ts — Normalize Italian citations and official locators without network access. */
import {
  type ActCoordinates,
  actCoordinatesSchema,
  type DateSelection,
  type ISODate,
  isoDateSchema,
  legalSuffixSchema,
  type ProvisionAddress,
  provisionAddressSchema,
  romeToday,
} from './contracts.js';
import { ACT_TYPES, type ActType, actUrn, CODE_ALIASES, findActType } from './reference.js';

interface CitationSelectors {
  annex?: number;
  date_selection?: DateSelection;
  provision?: ProvisionAddress;
}

/** Locator and verification criteria with any selectors carried by the citation. */
export type ParsedCitation =
  | ({ kind: 'coordinates'; coordinates: ActCoordinates } & CitationSelectors)
  | ({
      kind: 'citation';
      type?: ActType;
      number?: string;
      year: number;
      alternate_year?: number;
      enacted_on?: ISODate;
      urn?: string;
    } & CitationSelectors)
  | { kind: 'unrecognized_citation' | 'unsupported_identifier' };

const suffix = legalSuffixSchema.options.join('|');
const articleLabel = `(\\d+)(?:[- ]?(${suffix}))?`;
const commaLabel = `\\d+(?:[- ]?(?:${suffix}))?`;
const articleToken = new RegExp(`\\b(?:art(?:icolo)?\\.?\\s*)${articleLabel}\\b`, 'i');
const commaToken = new RegExp(
  `\\b(?:comm[ai]|co\\.)\\s*(${commaLabel}(?:(?:\\.\\.|-)${commaLabel})?)\\b`,
  'i',
);
const letterToken = /\b(?:lettera|lett\.?)\s*([a-z]+)\b\)?/i;
const annexToken = /\ball(?:egato|\.)\s*(?:n\.?\s*)?(\d+)\b/i;
const articleOnly = new RegExp(`^${articleLabel}$`, 'i');
const leadingBareArticle = new RegExp(
  `^${articleLabel}(?=\\s*(?:[,;]|comm[ai]\\b|co\\.|all(?:egato|\\.)))`,
  'i',
);

function commaSelector(label: string | undefined): string | undefined {
  return label?.toLowerCase().replace(/(\d)\s*([a-z])/g, '$1-$2');
}

function stripConnectors(value: string): string {
  return value
    .trim()
    .replace(/^([,;:.\s]|\b(?:di|del|dello|della|dei|degli|delle)\b|\bdell['’])+/i, '')
    .replace(/[,;:.\s]+$/, '');
}

function splitProvision(value: string): {
  remainder: string;
  hasArticle: boolean;
  provision?: ProvisionAddress;
  annex?: number;
} {
  const article = articleToken.exec(value);
  const annexTokenMatch = annexToken.exec(value);
  const annex = annexTokenMatch?.[1] === undefined ? undefined : Number(annexTokenMatch[1]);
  if (!article) {
    return {
      remainder: stripConnectors(annexTokenMatch ? value.replace(annexTokenMatch[0], ' ') : value),
      hasArticle: false,
      ...(annex === undefined ? {} : { annex }),
    };
  }
  const comma = commaToken.exec(value);
  const letter = letterToken.exec(value);
  const parsed = provisionAddressSchema.safeParse({
    article: article[1],
    suffix: article[2]?.toLowerCase(),
    annex,
    comma: commaSelector(comma?.[1]),
    letter: letter?.[1]?.toLowerCase(),
  });
  for (const match of [article, annexTokenMatch, comma, letter]) {
    if (match) value = value.replace(match[0], ' ');
  }
  return {
    remainder: stripConnectors(value),
    hasArticle: true,
    ...(parsed.success ? { provision: parsed.data } : {}),
  };
}

/** Parse a structured address or an Italian article, comma, letter and annex selector. */
export function parseProvisionAddress(
  input: string | ProvisionAddress,
): ProvisionAddress | undefined {
  const value = typeof input === 'string' ? input.trim() : input;
  if (typeof value !== 'string') {
    const parsed = provisionAddressSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  }
  const bareArticle = articleOnly.exec(value);
  if (bareArticle) {
    const parsed = provisionAddressSchema.safeParse({
      article: bareArticle[1],
      suffix: bareArticle[2]?.toLowerCase(),
    });
    return parsed.success ? parsed.data : undefined;
  }
  const selector = leadingBareArticle.test(value) ? `art. ${value}` : value;
  const { provision, remainder } = splitProvision(selector);
  return remainder ? undefined : provision;
}

const urnGrammar = new RegExp(
  `^urn:nir:stato:([a-z.]+):(\\d{4}(?:-\\d{2}-\\d{2})?)(?:;(\\d+))?(?::(\\d+))?(?:~art${articleLabel}(?:-com(${commaLabel})(?:-let([a-z]+))?)?)?(?:(@originale)|!vig=(\\d{4}-\\d{2}-\\d{2}))?$`,
);

function parseUrn(value: string): ParsedCitation {
  const canonical = value
    .toLowerCase()
    .replace(
      /^urn:nir:presidente\.repubblica:decreto:/,
      'urn:nir:stato:decreto.del.presidente.della.repubblica:',
    );
  const match = urnGrammar.exec(canonical);
  if (!match) return { kind: 'unsupported_identifier' };
  const [, token, date, number, annexLabel, article, articleSuffix, comma, letter, original, asOf] =
    match;
  const type = ACT_TYPES.find((entry) => entry.urn_token === token);
  const year = Number(date?.slice(0, 4));
  if (
    !type ||
    !date ||
    !year ||
    (type.code !== 'COS' && !number) ||
    (number && Number(number) === 0)
  ) {
    return { kind: 'unsupported_identifier' };
  }
  if (
    (date.length !== 4 && !isoDateSchema.safeParse(date).success) ||
    (asOf && !isoDateSchema.safeParse(asOf).success)
  ) {
    return { kind: 'unsupported_identifier' };
  }
  const annex = annexLabel === undefined ? undefined : Number(annexLabel);
  if (annex !== undefined && (!Number.isSafeInteger(annex) || annex < 1))
    return { kind: 'unsupported_identifier' };
  const parsed = provisionAddressSchema.safeParse({
    article,
    suffix: articleSuffix,
    annex,
    comma: commaSelector(comma),
    letter,
  });
  const urn = `urn:nir:stato:${token}:${date}${number ? `;${number}` : ''}`;
  const dateSelection = original
    ? ({ kind: 'original' } as const)
    : asOf
      ? ({ kind: 'date', as_of: asOf } as const)
      : undefined;
  return {
    kind: 'citation',
    type,
    year,
    urn,
    ...(number ? { number: normalizeNumber(number) } : {}),
    ...(date.length > 4 ? { enacted_on: date } : {}),
    ...(annex === undefined ? {} : { annex }),
    ...(parsed.success ? { provision: parsed.data } : {}),
    ...(dateSelection ? { date_selection: dateSelection } : {}),
  };
}

function decodeOnce(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function parseEli(value: string): ParsedCitation {
  const match =
    /^\/?eli\/id\/(\d{4})\/(\d{2})\/(\d{2})\/([a-z0-9]+)\/(original|consolidated)(?:\/(\d{4})(\d{2})(\d{2}))?\/?$/i.exec(
      value,
    );
  if (!match) return { kind: 'unsupported_identifier' };
  const [, year, month, day, code, mode, versionYear, versionMonth, versionDay] = match;
  const coordinates = actCoordinatesSchema.safeParse({
    codice_redazionale: code,
    data_gu: `${year}-${month}-${day}`,
  });
  if (!coordinates.success) return { kind: 'unsupported_identifier' };
  if (mode?.toUpperCase() === 'ORIGINAL') {
    return versionYear
      ? { kind: 'unsupported_identifier' }
      : {
          kind: 'coordinates',
          coordinates: coordinates.data,
          date_selection: { kind: 'original' },
        };
  }
  if (versionYear) {
    const date = isoDateSchema.safeParse(`${versionYear}-${versionMonth}-${versionDay}`);
    return date.success
      ? {
          kind: 'coordinates',
          coordinates: coordinates.data,
          date_selection: { kind: 'date', as_of: date.data },
        }
      : { kind: 'unsupported_identifier' };
  }
  return { kind: 'coordinates', coordinates: coordinates.data };
}

function parseOfficialUrl(value: string): ParsedCitation {
  const url = URL.parse(value);
  if (
    !url ||
    !['https:', 'http:'].includes(url.protocol) ||
    !['normattiva.it', 'www.normattiva.it'].includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash
  ) {
    return { kind: 'unsupported_identifier' };
  }
  const path = decodeOnce(url.pathname);
  if (path?.toLowerCase() === '/uri-res/n2ls' && url.search) {
    const urn = decodeOnce(url.search.slice(1));
    return urn ? parseUrn(urn) : { kind: 'unsupported_identifier' };
  }
  return path && !url.search ? parseEli(path) : { kind: 'unsupported_identifier' };
}

const months = [
  'gennaio',
  'febbraio',
  'marzo',
  'aprile',
  'maggio',
  'giugno',
  'luglio',
  'agosto',
  'settembre',
  'ottobre',
  'novembre',
  'dicembre',
];
const longCitation = new RegExp(
  `^(.*?)(\\d{1,2}|1[°º])\\s+(${months.join('|')})\\s+(\\d{4})(?:\\s*,?\\s*(?:n(?:umero)?\\.?\\s*)?(\\d+))?$`,
  'i',
);
const yearCitation = /^(.+?\bn(?:umero)?\.?\s*)(\d+)\s+del\s+(\d{4})$/i;

function shortCitation(value: string) {
  const slash = value.lastIndexOf('/');
  if (slash < 0) return;
  const year = value.slice(slash + 1).trimStart();
  if (!/^(?:\d{2}|\d{4})$/.test(year)) return;
  const prefix = value.slice(0, slash).trimEnd();
  let start = prefix.length;
  while (start > 0) {
    const digit = prefix.charCodeAt(start - 1);
    if (digit < 48 || digit > 57) break;
    start--;
  }
  if (start === prefix.length) return;
  return { type: prefix.slice(0, start), number: prefix.slice(start), year };
}

function normalizeNumber(label: string): string {
  return label.replace(/^0+(?=\d)/, '');
}

function italianAct(value: string): ParsedCitation {
  const normalized = value.toLowerCase().replace(/[.\s]+/g, '');
  const alias = CODE_ALIASES.find((entry) =>
    [entry.alias, entry.label].some(
      (form) => form.toLowerCase().replace(/[.\s]+/g, '') === normalized,
    ),
  );
  if (alias) {
    const type = findActType(alias.type_code);
    const { number } = alias;
    const urn = actUrn(type, alias.enacted_on, number);
    return {
      kind: 'citation',
      year: Number(alias.enacted_on.slice(0, 4)),
      enacted_on: alias.enacted_on,
      ...(type ? { type } : {}),
      ...(number ? { number } : {}),
      ...(alias.annex === undefined ? {} : { annex: alias.annex }),
      ...(urn ? { urn } : {}),
    };
  }
  const long = longCitation.exec(value);
  const byYear = long ? undefined : yearCitation.exec(value);
  const short = long || byYear ? undefined : shortCitation(value);
  if (!long && !byYear && !short) return { kind: 'unrecognized_citation' };
  const typeLabel = (long?.[1] ?? byYear?.[1] ?? short?.type ?? '')
    .replace(/\bn(?:umero)?\.?\s*$/i, '')
    .replace(/[,;\s]+$/, '');
  const type = typeLabel ? findActType(typeLabel) : undefined;
  if (typeLabel && !type) return { kind: 'unrecognized_citation' };
  const shortYear = short?.year.length === 2;
  const year = shortYear
    ? 1900 + Number(short.year)
    : Number(long?.[4] ?? byYear?.[3] ?? short?.year);
  const label = long?.[5] ?? byYear?.[2] ?? short?.number;
  const number = label ? normalizeNumber(label) : undefined;
  if (!year || number === '0' || (!number && type?.code !== 'COS'))
    return { kind: 'unrecognized_citation' };
  const month = long?.[3]?.toLowerCase();
  const day = long?.[2]?.replace(/[°º]$/, '').padStart(2, '0');
  const result =
    long && month
      ? isoDateSchema.safeParse(
          `${long[4]}-${String(months.indexOf(month) + 1).padStart(2, '0')}-${day}`,
        )
      : undefined;
  if (result && !result.success) return { kind: 'unrecognized_citation' };
  return {
    kind: 'citation',
    year,
    ...(shortYear &&
      year + 100 <= Number(romeToday().slice(0, 4)) && {
        alternate_year: year + 100,
      }),
    ...(type ? { type } : {}),
    ...(number ? { number } : {}),
    ...(result?.success ? { enacted_on: result.data } : {}),
  };
}

/** Parse official identifiers or derive exact search criteria from an Italian citation. */
export function parseCitation(input: string | ActCoordinates): ParsedCitation {
  if (typeof input !== 'string') {
    const coordinates = actCoordinatesSchema.safeParse(input);
    return coordinates.success
      ? { kind: 'coordinates', coordinates: coordinates.data }
      : { kind: 'unsupported_identifier' };
  }
  const value = input.trim();
  if (/^urn:/i.test(value)) return parseUrn(value);
  if (/^\/?eli\//i.test(value)) {
    const eli = decodeOnce(value);
    return eli ? parseEli(eli) : { kind: 'unsupported_identifier' };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return parseOfficialUrl(value);
  const { remainder, hasArticle, provision, annex } = splitProvision(value);
  if (hasArticle && !provision) return { kind: 'unrecognized_citation' };
  const act = italianAct(remainder);
  if (act.kind !== 'citation') return act;
  const explicitAnnex = provision?.annex ?? annex;
  if (explicitAnnex !== undefined && (!Number.isSafeInteger(explicitAnnex) || explicitAnnex < 1)) {
    return { kind: 'unrecognized_citation' };
  }
  const selectedAnnex = explicitAnnex ?? act.annex;
  return {
    ...act,
    ...(selectedAnnex === undefined ? {} : { annex: selectedAnnex }),
    ...(provision
      ? {
          provision:
            selectedAnnex === undefined ? provision : { ...provision, annex: selectedAnnex },
        }
      : {}),
  };
}
