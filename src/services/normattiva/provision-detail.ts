/** @fileoverview Obtain and cache verified article detail independently of comma selection. */

import { serializationError } from '@cyanheads/mcp-ts-core/errors';
import { isAttachmentIndex, parseArticleHtml } from '../../domain/article-html.js';
import {
  type ActCoordinates,
  type DateSelection,
  type ISODate,
  isoDateSchema,
  type ProvisionAddress,
  type VerifiedActIdentity,
} from '../../domain/contracts.js';
import {
  type LegalNode,
  legalLabel,
  mayBeFirstArticleFragment,
  selectProvision,
} from '../../domain/legal-text.js';
import {
  actCoordinatesKey,
  actUrn,
  articleApiUrn,
  articleUrn,
  CONSTITUTION,
  findActType,
  isConstitution,
  labelNumber,
  normattivaUrnUrl,
} from '../../domain/reference.js';
import { actFromDetail, detailPublicationDate } from './act-from-detail.js';
import { getNormattivaClient } from './normattiva-client.js';
import type {
  NormattivaCoordinatesRequest,
  NormattivaDetailAct,
  NormattivaDetailResult,
} from './normattiva-dto.js';
import { endedInReset } from './normattiva-transport.js';
import { searchActs } from './search-acts.js';

interface Validity {
  valid_from?: ISODate;
  valid_to?: ISODate | null;
}

interface Article {
  /** Length of the source HTML, which bounds the cache. */
  characters: number;
  possiblyPartial: boolean;
  status: 'article';
  tree: LegalNode;
  validity: Validity;
}

type ArticleRead =
  | Article
  | { status: 'article_absent' | 'attachment_index' | 'unsupported_address' }
  | { status: 'not_yet_in_force' | 'not_yet_readable'; valid_from: ISODate }
  | { status: 'unverified_fragment' }
  | { status: 'upstream_refused'; retry_after_seconds?: number }
  | { status: 'ambiguous'; candidates: VerifiedActIdentity[] };

const cache = new Map<string, { article: Article; expiresAt: number }>();
const maxCachedCharacters = 2_000_000;
let cachedCharacters = 0;

function cacheArticle(key: string, article: Article, ttlMs: number) {
  const size = article.characters;
  if (size > maxCachedCharacters) return;
  cachedCharacters -= cache.get(key)?.article.characters ?? 0;
  cache.delete(key);
  for (const [oldKey, entry] of cache) {
    if (cache.size < 100 && cachedCharacters + size <= maxCachedCharacters) break;
    cache.delete(oldKey);
    cachedCharacters -= entry.article.characters;
  }
  cache.set(key, { article, expiresAt: Date.now() + ttlMs });
  cachedCharacters += size;
}

function readCache(key: string): Article | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  cache.delete(key);
  if (entry.expiresAt <= Date.now()) {
    cachedCharacters -= entry.article.characters;
    return undefined;
  }
  cache.set(key, entry);
  return entry.article;
}

function compactDate(value: string | null | undefined): ISODate | undefined {
  if (!value) return undefined;
  const parsed = isoDateSchema.safeParse(
    `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`,
  );
  if (!parsed.success)
    throw invalidArticle('Normattiva returned an invalid article validity date.');
  return parsed.data;
}

function validityOf(detail: NormattivaDetailAct): Validity {
  const valid_from = compactDate(detail.articoloDataInizioVigenza);
  const valid_to =
    detail.articoloDataFineVigenza === '99999999'
      ? null
      : compactDate(detail.articoloDataFineVigenza);
  if (valid_from && valid_to && valid_from > valid_to) {
    throw invalidArticle('Normattiva returned reversed article validity dates.');
  }
  return {
    ...(valid_from && { valid_from }),
    ...(valid_to !== undefined && { valid_to }),
  };
}

function invalidArticle(message: string) {
  return serializationError(message, { reason: 'unexpected_upstream_response' });
}

function hasAbsenceMarker(node: LegalNode): boolean {
  if (!node.children.every((child) => typeof child === 'string')) return false;
  const [first, second, extra] = node.children.join('').trim().split('\n', 3);
  if (first === undefined || extra !== undefined) return false;
  const marker = /^NON ANCORA ESISTENTE O VIGENTE[.!]?$/i;
  if (second === undefined) return marker.test(first);
  return (
    legalLabel('article', first) === legalLabel('article', node.label) && marker.test(second.trim())
  );
}

function nextIsoDate(date: ISODate): ISODate {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const next = new Date(0);
  next.setUTCFullYear(year, month - 1, day + 1);
  return next.toISOString().slice(0, 10);
}

function publicationMatches(detail: NormattivaDetailAct, act: VerifiedActIdentity): boolean {
  const code = detail.codiceRedazionale?.toUpperCase();
  const typeCode = detail.tipoProvvedimentoCodice?.trim().toUpperCase();
  const detailCodeType = typeCode ? findActType(typeCode) : undefined;
  const typeName = detail.tipoProvvedimentoDescrizione?.trim();
  const detailType = typeName ? findActType(typeName) : undefined;
  const actIssue = act.numero_gu && /^\d+$/.test(act.numero_gu) ? Number(act.numero_gu) : undefined;
  const number = detail.numeroProvvedimento || labelNumber(detail.titolo);
  const [year, month, day] = act.enacted_on?.split('-').map(Number) ?? [];
  const sparseConstitution = isConstitution(act.type_code, act);
  const matchesDatePart = (expected: number | undefined, upstream: number | null | undefined) =>
    expected === undefined ||
    upstream == null ||
    upstream === expected ||
    (sparseConstitution && upstream === 0);
  return (
    detailPublicationDate(detail) === act.data_gu &&
    (!code || code === act.codice_redazionale) &&
    (!actIssue ||
      detail.numeroGU == null ||
      detail.numeroGU <= 0 ||
      detail.numeroGU === actIssue) &&
    (!act.type_code ||
      !typeCode ||
      typeCode === act.type_code ||
      (detailCodeType ?? detailType)?.code === act.type_code) &&
    (!typeName ||
      (detailType && act.type_code
        ? detailType.code === act.type_code
        : typeName.toUpperCase() === act.type.toUpperCase())) &&
    (!number || (!sparseConstitution && (!act.number || Number(number) === Number(act.number)))) &&
    matchesDatePart(year, detail.annoProvvedimento) &&
    matchesDatePart(month, detail.meseProvvedimento) &&
    matchesDatePart(day, detail.giornoProvvedimento)
  );
}

async function sameDayPublications(
  act: VerifiedActIdentity,
  signal: AbortSignal,
): Promise<VerifiedActIdentity[]> {
  const number = Number(act.number);
  if ((!Number.isSafeInteger(number) || number < 1) && act.type_code !== 'COS') return [];
  const [year, month, day] = isConstitution(act.type_code, act)
    ? []
    : (act.enacted_on?.split('-').map(Number) ?? []);
  const matches = new Map<string, VerifiedActIdentity>();
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const page = await searchActs(
      {
        ...(act.type_code && { type: act.type_code }),
        ...(Number.isSafeInteger(number) && number > 0 && { number }),
        ...(year && { year }),
        ...(month && { month }),
        ...(day && { day }),
        published_from: act.data_gu,
        published_to: act.data_gu,
        limit: 500,
        sort: 'newest',
        offset,
      },
      signal,
    );
    for (const candidate of page.acts) {
      if (
        candidate.data_gu !== act.data_gu ||
        (act.type_code && candidate.type_code !== act.type_code) ||
        (act.number && candidate.number !== act.number) ||
        (act.enacted_on && candidate.enacted_on !== act.enacted_on)
      )
        continue;
      matches.set(actCoordinatesKey(candidate), candidate);
    }
    offset = page.next_offset;
  }
  return [...matches.values()];
}

function coordinatesRequest(
  act: ActCoordinates,
  address: ProvisionAddress,
  selection: DateSelection,
): NormattivaCoordinatesRequest | undefined {
  const article = Number(address.article);
  if (
    selection.kind !== 'date' ||
    address.annex ||
    address.article.startsWith('0') ||
    (address.suffix && address.suffix !== 'bis') ||
    !Number.isSafeInteger(article) ||
    article < 1 ||
    article > 2_147_483_647
  )
    return undefined;
  return {
    dataGU: act.data_gu,
    codiceRedazionale: act.codice_redazionale,
    idArticolo: article,
    sottoArticolo: address.suffix === 'bis' ? 2 : 1,
    sottoArticolo1: 0,
    dataVigenza: selection.as_of,
  };
}

/** An official reference retains the exact article and original or dated selector. */
export function provisionUrl(
  act: VerifiedActIdentity,
  address: ProvisionAddress,
  date: DateSelection,
): string | undefined {
  return act.urn && normattivaUrnUrl(articleUrn(act.urn, address, date));
}

/** What every article read of one provision call shares. */
interface ReadContext {
  act: VerifiedActIdentity;
  /** Publications of the act's number on its day, searched once however many articles need them. */
  publications: () => Promise<VerifiedActIdentity[]>;
  selection: DateSelection;
  signal: AbortSignal;
  today: ISODate;
}

/**
 * Read articles of one act at one version, each at its uniquely verified address and with only its
 * evidenced validity.
 *
 * The API has two article routes. Publication coordinates always return the current form, for the
 * addresses they can express. An act-level URN takes a date or the original version, but the route
 * resets connections for minutes at a time, and its answers rarely name the publication, which then
 * takes a search to verify. So today's reads go by coordinates and the rest by URN. Each route
 * stands in for the other: a refused URN read still answers when the current form was already in
 * force on the requested date, and once a reset ends a read of today's form, the call's later reads
 * go by URN, which refuses an article alone instead of failing the call.
 */
export function createArticleReader(
  act: VerifiedActIdentity,
  selection: DateSelection,
  today: ISODate,
  signal: AbortSignal,
): (address: ProvisionAddress) => Promise<ArticleRead> {
  let search: Promise<VerifiedActIdentity[]> | undefined;
  const context: ReadContext = {
    act,
    selection,
    today,
    signal,
    publications: () => {
      search ??= sameDayPublications(act, signal);
      return search;
    },
  };
  const client = getNormattivaClient();
  const apiUrn = articleApiUrn(act);
  const isCurrent = selection.kind === 'date' && selection.as_of === today;
  const ttlMs = selection.kind === 'date' && selection.as_of >= today ? 120_000 : 3_600_000;
  let currentFormFailed = false;

  const readCurrentForm = async (
    address: ProvisionAddress,
    request: NormattivaCoordinatesRequest,
  ) =>
    interpretDetail(
      await client.detailCoordinates(request, signal),
      address,
      'coordinates',
      context,
    );

  /** Answer a refused dated read, or nothing. One failure ends the attempts, so an outage stays cheap. */
  const recoverRefusal = async (
    address: ProvisionAddress,
    request: NormattivaCoordinatesRequest | undefined,
  ): Promise<ArticleRead | undefined> => {
    if (!request || currentFormFailed) return undefined;
    try {
      const current = await readCurrentForm(address, request);
      return current.status === 'article' || current.status === 'not_yet_in_force'
        ? current
        : undefined;
    } catch {
      signal.throwIfAborted();
      currentFormFailed = true;
      return undefined;
    }
  };

  return async (address) => {
    const key = JSON.stringify([
      actCoordinatesKey(act),
      address.annex,
      address.article,
      address.suffix,
      selection,
    ]);
    const cached = readCache(key);
    if (cached) return cached;
    const request = coordinatesRequest(act, address, selection);
    let read: ArticleRead | undefined;
    if (request && !apiUrn) {
      read = await readCurrentForm(address, request);
    } else if (request && isCurrent && !currentFormFailed) {
      try {
        read = await readCurrentForm(address, request);
      } catch (error) {
        if (!endedInReset(error)) throw error;
        currentFormFailed = true;
      }
    }
    if (!read && apiUrn) {
      const urn = articleUrn(apiUrn, address, selection);
      const result = await client.detailUrn({ urn }, signal, { verifiedArticle: true });
      read = await interpretDetail(result, address, 'urn', context);
      if (read.status === 'upstream_refused') {
        read = (await recoverRefusal(address, request)) ?? read;
      }
    }
    if (!read) return { status: 'unsupported_address' };
    if (read.status === 'article') cacheArticle(key, read, ttlMs);
    return read;
  };
}

/** Verify one article response against the requested publication, address and version. */
async function interpretDetail(
  result: NormattivaDetailResult,
  address: ProvisionAddress,
  route: 'coordinates' | 'urn',
  { act, publications, selection, signal, today }: ReadContext,
): Promise<ArticleRead> {
  signal.throwIfAborted();
  if (result.status === 'unsupported_address') return result;
  if (result.status === 'upstream_refused') {
    return {
      status: 'upstream_refused',
      ...(result.retryAfterSeconds !== undefined && {
        retry_after_seconds: result.retryAfterSeconds,
      }),
    };
  }
  if (result.status === 'not_found') {
    if (result.reason === 'article_absent') return { status: 'article_absent' };
    throw invalidArticle(
      'Normattiva did not recognize the verified publication when reading its article.',
    );
  }
  let detail: NormattivaDetailAct;
  if (result.status === 'ambiguous') {
    const matching = result.candidates.filter((candidate) => publicationMatches(candidate, act));
    const exact = matching.filter((candidate) => candidate.codiceRedazionale);
    const matched = exact.length > 0 ? exact : matching;
    if (matched.length === 1 && matched[0]) {
      detail = matched[0];
    } else {
      const candidates = result.candidates.flatMap((candidate) => {
        if (!candidate.codiceRedazionale) return [];
        const identity = actFromDetail(candidate);
        return identity.codice_redazionale && identity.data_gu
          ? [
              {
                ...identity,
                codice_redazionale: identity.codice_redazionale,
                data_gu: identity.data_gu,
              },
            ]
          : [];
      });
      if (candidates.length > 1) {
        const distinct = [
          ...new Map(
            candidates.map((candidate) => [actCoordinatesKey(candidate), candidate]),
          ).values(),
        ];
        if (distinct.length < 2)
          throw invalidArticle('Normattiva returned duplicate publication candidates.');
        return { status: 'ambiguous', candidates: distinct };
      }
      throw invalidArticle(
        'Normattiva did not provide exact coordinates for its publication candidates.',
      );
    }
  } else {
    detail = result.act;
  }
  if (!publicationMatches(detail, act))
    throw invalidArticle('Normattiva returned an article for a different publication.');
  const canonicalConstitution =
    isConstitution(act.type_code, act) &&
    act.urn === actUrn(findActType(CONSTITUTION.type_code), CONSTITUTION.enacted_on, undefined) &&
    (detail.tipoProvvedimentoCodice === CONSTITUTION.type_code ||
      findActType(detail.tipoProvvedimentoDescrizione ?? '')?.code === CONSTITUTION.type_code);
  if (route === 'urn' && !detail.codiceRedazionale && !canonicalConstitution) {
    const candidates = await publications();
    if (candidates.length > 1) return { status: 'ambiguous', candidates };
    if (
      candidates.length !== 1 ||
      !candidates.some((candidate) => actCoordinatesKey(candidate) === actCoordinatesKey(act))
    ) {
      throw invalidArticle(
        'Normattiva did not uniquely identify the publication of its URN response.',
      );
    }
  }
  if (!detail.articoloHtml?.trim()) return { status: 'unsupported_address' };
  const tree = parseArticleHtml(detail.articoloHtml);
  if (address.annex !== undefined && isAttachmentIndex(tree)) {
    const { valid_from, valid_to } = validityOf(detail);
    if (
      selection.kind === 'date' &&
      ((valid_from && selection.as_of < valid_from) || (valid_to && selection.as_of > valid_to))
    ) {
      throw invalidArticle('Normattiva HTML does not identify the requested article.');
    }
    return { status: 'attachment_index' };
  }
  const selector = {
    article: address.article,
    ...(address.suffix && { suffix: address.suffix }),
    ...(address.annex && { annex: address.annex }),
  };
  const selected = selectProvision(tree, selector, { articleResponse: true });
  if (selected.status !== 'found') {
    throw invalidArticle('Normattiva HTML does not identify the requested article.');
  }
  if (detail.articoloDataInizioVigenza === '0') {
    const end = compactDate(detail.articoloDataFineVigenza);
    if (selection.kind === 'date' && end && hasAbsenceMarker(selected.node)) {
      const scheduled = end >= today && end < '9999-12-31';
      if (selection.as_of <= end) {
        return scheduled
          ? { status: 'not_yet_in_force', valid_from: nextIsoDate(end) }
          : { status: 'article_absent' };
      }
      // The coordinates route ignores the requested date, so it serves no text until entry into force.
      if (route === 'coordinates' && scheduled) {
        return { status: 'not_yet_readable', valid_from: nextIsoDate(end) };
      }
    }
    throw invalidArticle('Normattiva returned an unrecognized article absence placeholder.');
  }
  const possiblyPartial = mayBeFirstArticleFragment(selected.node);
  const validity = validityOf(detail);
  if (selection.kind === 'date') {
    const { valid_from, valid_to } = validity;
    if (
      (valid_from && selection.as_of < valid_from) ||
      (valid_to && selection.as_of > valid_to) ||
      // The current form stands for another date only through its validity.
      (((route === 'coordinates' && selection.as_of !== today) || possiblyPartial) &&
        (!valid_from || valid_to === undefined))
    ) {
      return { status: possiblyPartial ? 'unverified_fragment' : 'unsupported_address' };
    }
  }
  return {
    status: 'article',
    tree,
    validity,
    possiblyPartial,
    characters: detail.articoloHtml.length,
  };
}
