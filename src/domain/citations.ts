/** src/domain/citations.ts — Normalize Italian citations and official locators without network access. */
import {
  type ActCoordinates,
  actCoordinatesSchema,
  type DateSelection,
  type ISODate,
  isoDateSchema,
  legalSuffixPattern,
  type ProvisionAddress,
  provisionAddressSchema,
  romeToday,
} from './contracts.js';
import {
  ACT_TYPES,
  type ActType,
  actUrn,
  CODE_ALIASES,
  findActType,
  findCodeByToken,
  isCodeAct,
} from './reference.js';

interface CitationSelectors {
  annex?: number;
  date_selection?: DateSelection;
  /** Present only when `annex` came from `allegato N` / `all. N` text (never a code alias or URN `:<n>`). */
  printedAnnex?: true;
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

const suffix = legalSuffixPattern();
const urnSuffix = legalSuffixPattern('-?');
const articleLabel = `(\\d+(?:\\.[1-9]\\d*)?)(?:[- ]?((?:${suffix})(?:\\.[1-9]\\d*)?))?(?!\\.\\d)`;
const commaLabel = `\\d+(?:[- ]?(?:${suffix}))?`;
const urnArticleLabel = `(\\d+(?:\\.[1-9]\\d*)?)(?:[- ]?((?:${urnSuffix})(?:\\.[1-9]\\d*)?))?(?!\\.\\d)`;
const urnCommaLabel = `\\d+(?:[- ]?(?:${urnSuffix}))?`;
const articleToken = new RegExp(`\\b(?:art(?:icolo)?\\.?\\s*)${articleLabel}\\b`, 'i');
const commaToken = new RegExp(
  `\\b(?:comm[ai]|co\\.)\\s*(${commaLabel}(?:(?:\\.\\.|-)${commaLabel})?)\\b`,
  'i',
);
const letterToken = new RegExp(
  `\\b(?:lettera|lett\\.?)\\s*([a-z]+(?:[- ](?:${suffix}))?)\\b\\)?`,
  'i',
);
const annexToken = /\ball(?:egato|\.)\s*(?:n\.?\s*)?(\d+)\b/i;
const articleOnly = new RegExp(`^${articleLabel}$`, 'i');
const leadingBareArticle = new RegExp(
  `^${articleLabel}(?=\\s*(?:[,;]|comm[ai]\\b|co\\.|all(?:egato|\\.)))`,
  'i',
);

function commaSelector(label: string | undefined): string | undefined {
  return label
    ?.toLowerCase()
    .replace(/(\d)\s*([a-z])/g, '$1-$2')
    .replace(/\s+/g, '-');
}

function letterSelector(label: string | undefined): string | undefined {
  return label?.toLowerCase().replace(/\s+/g, '-');
}

function trimRightSeparators(value: string, extra: string): string {
  let end = value.length;
  while (end > 0) {
    const ch = value[end - 1] ?? '';
    if (!/\s/.test(ch) && !extra.includes(ch)) break;
    end--;
  }
  return value.slice(0, end);
}

function stripConnectors(value: string): string {
  return trimRightSeparators(
    value.trim().replace(/^([,;:.\s]|\b(?:di|del|dello|della|dei|degli|delle)\b|\bdell['’])+/i, ''),
    ',;:.',
  );
}

function splitProvision(value: string): {
  annex?: number;
  hasArticle: boolean;
  printedAnnex: boolean;
  provision?: ProvisionAddress;
  remainder: string;
} {
  const article = articleToken.exec(value);
  const annexTokenMatch = annexToken.exec(value);
  const printedAnnex = annexTokenMatch !== null;
  const annex = annexTokenMatch?.[1] === undefined ? undefined : Number(annexTokenMatch[1]);
  if (!article) {
    return {
      remainder: stripConnectors(annexTokenMatch ? value.replace(annexTokenMatch[0], ' ') : value),
      hasArticle: false,
      printedAnnex,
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
    letter: letterSelector(letter?.[1]),
  });
  for (const match of [article, annexTokenMatch, comma, letter]) {
    if (match) value = value.replace(match[0], ' ');
  }
  return {
    remainder: stripConnectors(value),
    hasArticle: true,
    printedAnnex,
    ...(parsed.success ? { provision: parsed.data } : {}),
  };
}

/** Parsed Italian provision selector together with whether `annex` came from `allegato N` / `all. N` text. */
export interface ParsedProvisionSelector {
  address: ProvisionAddress;
  printedAnnex: boolean;
}

/** Parse an Italian provision selector string and report whether `annex` came from `allegato N` / `all. N`. */
export function parseProvisionSelector(input: string): ParsedProvisionSelector | undefined {
  const value = input.trim();
  const bareArticle = articleOnly.exec(value);
  if (bareArticle) {
    const parsed = provisionAddressSchema.safeParse({
      article: bareArticle[1],
      suffix: bareArticle[2]?.toLowerCase(),
    });
    return parsed.success ? { address: parsed.data, printedAnnex: false } : undefined;
  }
  const selector = leadingBareArticle.test(value) ? `art. ${value}` : value;
  const { provision, remainder, printedAnnex } = splitProvision(selector);
  return remainder || !provision ? undefined : { address: provision, printedAnnex };
}

/** Parse a structured address or an Italian article, comma, letter and annex selector. */
export function parseProvisionAddress(
  input: string | ProvisionAddress,
): ProvisionAddress | undefined {
  if (typeof input !== 'string') {
    const parsed = provisionAddressSchema.safeParse(input);
    return parsed.success ? parsed.data : undefined;
  }
  return parseProvisionSelector(input)?.address;
}

const urnGrammar = new RegExp(
  `^urn:nir:([a-z.]+):([a-z.]+):(\\d{4}(?:-\\d{2}-\\d{2})?)(?:;(\\d+))?(?::(\\d+))?(?:~art${urnArticleLabel}(?:-com(${urnCommaLabel})(?:-let([a-z]+(?:-(?:${urnSuffix}))?))?)?)?(?:(@originale)|!vig=(\\d{4}-\\d{2}-\\d{2})?)?$`,
);

/** Types Normattiva's own links name by the issuing office and the bare token `decreto`. */
const decreeTypesByIssuer = new Map([
  ['presidente.repubblica', 'PPR'],
  ['presidente.consiglio', 'PCM_DPC'],
]);

/** Act type of a URN's issuer and type tokens. Every other verified token is issued by `stato`. */
function urnActType(issuer: string, token: string): ActType | undefined {
  if (issuer === 'stato') return ACT_TYPES.find((entry) => entry.urn_token === token);
  return token === 'decreto' ? findActType(decreeTypesByIssuer.get(issuer) ?? '') : undefined;
}

function parseUrn(value: string): ParsedCitation {
  const match = urnGrammar.exec(value.toLowerCase());
  if (!match) return { kind: 'unsupported_identifier' };
  const [
    ,
    issuer = '',
    token = '',
    date,
    number,
    annexLabel,
    article,
    articleSuffix,
    comma,
    letter,
    original,
    asOf,
  ] = match;
  // Those links also name a code by its own token, with the date and number of its enacting act.
  const code = findCodeByToken(token);
  if (code && !(date && number && isCodeAct(code, date, number))) {
    return { kind: 'unsupported_identifier' };
  }
  const type = code ? findActType(code.type_code) : urnActType(issuer, token);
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
  const annex = annexLabel === undefined ? code?.annex : Number(annexLabel);
  if (annex !== undefined && (!Number.isSafeInteger(annex) || annex < 1))
    return { kind: 'unsupported_identifier' };
  const parsed = provisionAddressSchema.safeParse({
    article,
    suffix: articleSuffix,
    annex,
    comma: commaSelector(comma),
    letter,
  });
  if (article !== undefined && !parsed.success) return { kind: 'unsupported_identifier' };
  const urn = `urn:nir:stato:${type.urn_token}:${date}${number ? `;${number}` : ''}`;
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

const normattivaHosts = new Set(['normattiva.it', 'www.normattiva.it']);
const gazzettaHosts = new Set(['gazzettaufficiale.it', 'www.gazzettaufficiale.it']);

type ParamRead = { ok: true; value?: string } | { ok: false };

function singleParam(params: URLSearchParams, name: string): ParamRead {
  const values = params.getAll(name);
  if (values.length > 1) return { ok: false };
  return values[0] === undefined ? { ok: true } : { ok: true, value: values[0] };
}

function parseItalianSlashDate(value: string): ISODate | undefined {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return undefined;
  const [, day, month, year] = match;
  const parsed = isoDateSchema.safeParse(`${year}-${month}-${day}`);
  return parsed.success ? parsed.data : undefined;
}

function parseGazzettaEli(value: string): ParsedCitation {
  const match = /^\/eli\/id\/(\d{4})\/(\d{2})\/(\d{2})\/([a-z0-9]+)\/sg\/?$/i.exec(value);
  if (!match) return { kind: 'unsupported_identifier' };
  const [, year, month, day, code] = match;
  const coordinates = actCoordinatesSchema.safeParse({
    codice_redazionale: code,
    data_gu: `${year}-${month}-${day}`,
  });
  return coordinates.success
    ? { kind: 'coordinates', coordinates: coordinates.data }
    : { kind: 'unsupported_identifier' };
}

function parseOfficialQueryUrl(params: URLSearchParams, includeVersion: boolean): ParsedCitation {
  const published = singleParam(params, 'atto.dataPubblicazioneGazzetta');
  const code = singleParam(params, 'atto.codiceRedazionale');
  if (!published.ok || !code.ok || !published.value || !code.value) {
    return { kind: 'unsupported_identifier' };
  }
  const coordinates = actCoordinatesSchema.safeParse({
    codice_redazionale: code.value,
    data_gu: published.value,
  });
  if (!coordinates.success) return { kind: 'unsupported_identifier' };
  if (!includeVersion) return { kind: 'coordinates', coordinates: coordinates.data };

  const detail = singleParam(params, 'tipoDettaglio');
  const asOfParam = singleParam(params, 'dataVigenza');
  if (!detail.ok || !asOfParam.ok) return { kind: 'unsupported_identifier' };
  let asOf: ISODate | undefined;
  if (asOfParam.value) {
    asOf = parseItalianSlashDate(asOfParam.value);
    if (!asOf) return { kind: 'unsupported_identifier' };
  }
  const dateSelection: DateSelection | undefined =
    detail.value?.toLowerCase() === 'originario'
      ? { kind: 'original' }
      : asOf
        ? { kind: 'date', as_of: asOf }
        : undefined;
  return {
    kind: 'coordinates',
    coordinates: coordinates.data,
    ...(dateSelection ? { date_selection: dateSelection } : {}),
  };
}

function parseOfficialUrl(value: string): ParsedCitation {
  const url = URL.parse(value);
  if (!url || !['https:', 'http:'].includes(url.protocol)) {
    return { kind: 'unsupported_identifier' };
  }
  const isNormattiva = normattivaHosts.has(url.hostname);
  const isGazzetta = gazzettaHosts.has(url.hostname);
  if ((!isNormattiva && !isGazzetta) || url.port || url.username || url.password || url.hash) {
    return { kind: 'unsupported_identifier' };
  }
  const path = decodeOnce(url.pathname);
  if (!path) return { kind: 'unsupported_identifier' };
  const lowerPath = path.toLowerCase();
  if (isNormattiva && lowerPath === '/uri-res/n2ls') {
    if (!url.search) return { kind: 'unsupported_identifier' };
    const urn = decodeOnce(url.search.slice(1));
    return urn ? parseUrn(urn) : { kind: 'unsupported_identifier' };
  }
  if (lowerPath.startsWith('/eli/')) {
    if (url.search) return { kind: 'unsupported_identifier' };
    return isNormattiva ? parseEli(path) : parseGazzettaEli(path);
  }
  return parseOfficialQueryUrl(url.searchParams, isNormattiva);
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
const monthNumbers = new Map(months.map((name, index) => [name, index + 1]));

function trimRightIndex(value: string, end: number): number {
  while (end > 0 && /\s/.test(value[end - 1] ?? '')) end--;
  return end;
}

function readTrailingToken(
  value: string,
  end: number,
): { token: string; start: number } | undefined {
  const stop = trimRightIndex(value, end);
  let start = stop;
  while (start > 0 && !/\s/.test(value[start - 1] ?? '')) start--;
  return start < stop ? { token: value.slice(start, stop), start } : undefined;
}

function readTrailingDigits(
  value: string,
  end: number,
): { digits: string; start: number } | undefined {
  let start = end;
  while (start > 0) {
    const code = value.charCodeAt(start - 1);
    if (code < 48 || code > 57) break;
    start--;
  }
  return start < end ? { digits: value.slice(start, end), start } : undefined;
}

/** Match an optional trailing "n." / "numero" marker in O(1) by inspecting only the tail. */
function trailingNumberMarkerLength(value: string, end: number): number {
  const tail = value.slice(Math.max(0, end - 8), end);
  return /\b(n(?:umero)?\.?)$/i.exec(tail)?.[1]?.length ?? 0;
}

function readTrailingNumber(
  value: string,
  end: number,
  attachedSeparator: ',' | '.',
): { digits: string; prefixEnd: number } | undefined {
  const num = readTrailingDigits(value, end);
  if (!num) return undefined;
  const trimmedEnd = trimRightIndex(value, num.start);
  const markerLen = trailingNumberMarkerLength(value, trimmedEnd);
  if (markerLen > 0) return { digits: num.digits, prefixEnd: trimmedEnd - markerLen };
  if (trimmedEnd < num.start || value[trimmedEnd - 1] === attachedSeparator) {
    return { digits: num.digits, prefixEnd: trimmedEnd };
  }
  return undefined;
}

interface ItalianDateParts {
  day: string;
  month: number;
  prefixEnd: number;
  year: string;
}

/** Match "<day> <month> <yyyy>" ending at `end` in linear time without regex backtracking. */
function readTrailingItalianDate(value: string, end: number): ItalianDateParts | undefined {
  const yearTok = readTrailingToken(value, end);
  if (!yearTok || !/^\d{4}$/.test(yearTok.token)) return undefined;
  const monthTok = readTrailingToken(value, yearTok.start);
  const month = monthTok ? monthNumbers.get(monthTok.token.toLowerCase()) : undefined;
  if (!monthTok || !month) return undefined;
  const dayTok = readTrailingToken(value, monthTok.start);
  if (!dayTok) return undefined;
  let daySplit = 0;
  for (let i = dayTok.token.length - 1; i >= 0; i--) {
    const ch = dayTok.token[i];
    if (ch === '.' || ch === ',' || ch === ';') {
      daySplit = i + 1;
      break;
    }
  }
  const day = dayTok.token.slice(daySplit);
  if (!/^(?:\d{1,2}|1[°º])$/.test(day)) return undefined;
  return { day, month, year: yearTok.token, prefixEnd: dayTok.start + daySplit };
}

interface ParsedDateCitation {
  day?: string;
  month?: number;
  number?: string;
  type: string;
  year: string;
}

/** Parse "<type> [n.|numero] <number> del <d month yyyy>" and "<type> [n.|numero] <number> del <yyyy>". */
function parseDelCitation(value: string): ParsedDateCitation | undefined {
  const date = readTrailingItalianDate(value, value.length);
  let year: string;
  let delEnd: number;
  if (date) {
    year = date.year;
    delEnd = date.prefixEnd;
  } else {
    const yearTok = readTrailingToken(value, value.length);
    if (!yearTok || !/^\d{4}$/.test(yearTok.token)) return undefined;
    year = yearTok.token;
    delEnd = yearTok.start;
  }
  const delTok = readTrailingToken(value, delEnd);
  if (delTok?.token.toLowerCase() !== 'del') return undefined;

  const num = readTrailingNumber(value, trimRightIndex(value, delTok.start), '.');
  if (!num) return undefined;
  const type = trimRightSeparators(value.slice(0, num.prefixEnd), ',;');
  if (!type) return undefined;
  return {
    type,
    number: num.digits,
    year,
    ...(date ? { day: date.day, month: date.month } : {}),
  };
}

/** Parse "<type> <d month yyyy>[, [n.|numero] <number>]". */
function parseLongCitation(value: string): ParsedDateCitation | undefined {
  const num = readTrailingNumber(value, value.length, ',');
  if (num) {
    let dateEnd = trimRightIndex(value, num.prefixEnd);
    if (dateEnd > 0 && value[dateEnd - 1] === ',') dateEnd = trimRightIndex(value, dateEnd - 1);
    const date = readTrailingItalianDate(value, dateEnd);
    if (date) {
      return {
        type: value.slice(0, date.prefixEnd),
        day: date.day,
        month: date.month,
        year: date.year,
        number: num.digits,
      };
    }
  }
  const date = readTrailingItalianDate(value, value.length);
  if (!date) return undefined;
  return {
    type: value.slice(0, date.prefixEnd),
    day: date.day,
    month: date.month,
    year: date.year,
  };
}

function shortCitation(value: string) {
  const slash = value.lastIndexOf('/');
  if (slash < 0) return;
  const year = value.slice(slash + 1).trimStart();
  if (!/^(?:\d{2}|\d{4})$/.test(year)) return;
  const num = readTrailingDigits(value, trimRightIndex(value, slash));
  if (!num) return;
  return { type: value.slice(0, num.start), number: num.digits, year };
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
  const dated = parseDelCitation(value) ?? parseLongCitation(value);
  const short = dated ? undefined : shortCitation(value);
  if (!dated && !short) return { kind: 'unrecognized_citation' };
  const rawType = (dated?.type ?? short?.type ?? '').trimEnd();
  const markerLen = short ? trailingNumberMarkerLength(rawType, rawType.length) : 0;
  const typeLabel = trimRightSeparators(
    markerLen > 0 ? rawType.slice(0, rawType.length - markerLen) : rawType,
    ',;',
  );
  const type = typeLabel ? findActType(typeLabel) : undefined;
  if (typeLabel && !type) return { kind: 'unrecognized_citation' };
  const shortYear = short?.year.length === 2;
  const year = shortYear ? 1900 + Number(short.year) : Number(dated?.year ?? short?.year);
  const label = dated?.number ?? short?.number;
  const number = label ? normalizeNumber(label) : undefined;
  if (!year || number === '0' || (!number && type?.code !== 'COS'))
    return { kind: 'unrecognized_citation' };
  const day = dated?.day?.replace(/[°º]$/, '').padStart(2, '0');
  const result =
    dated?.month && day
      ? isoDateSchema.safeParse(`${dated.year}-${String(dated.month).padStart(2, '0')}-${day}`)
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
    ...(explicitAnnex === undefined ? {} : { printedAnnex: true as const }),
    ...(provision
      ? {
          provision:
            selectedAnnex === undefined ? provision : { ...provision, annex: selectedAnnex },
        }
      : {}),
  };
}
