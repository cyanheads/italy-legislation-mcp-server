/** @fileoverview Search and identify Normattiva acts by verified publication coordinates. */
import { serializationError, validationError } from '@cyanheads/mcp-ts-core/errors';
import { z } from 'zod';
import { extractEuReferences } from '../../domain/celex.js';
import { isoDateSchema, SOURCE, type VerifiedActIdentity } from '../../domain/contracts.js';
import {
  ACT_TYPES,
  actCoordinatesKey,
  findActType,
  normattivaEli,
  normattivaUrnUrl,
} from '../../domain/reference.js';
import { getNormattivaClient } from './normattiva-client.js';
import type {
  NormattivaAdvancedSearch,
  NormattivaSearchPage,
  NormattivaSearchRow,
} from './normattiva-dto.js';

const optionalText = z.string().trim().optional();
export const searchFilters = z.strictObject({
  query: optionalText.describe('Italian words in the title or article text.'),
  title_words: optionalText.describe('Italian words matched in the title only.'),
  type: optionalText.describe('Act type code or Italian name, e.g. PLE or LEGGE.'),
  number: z.int().positive().optional().describe('Annual act number.'),
  year: z.int().min(1).max(9999).optional().describe('Year of enactment.'),
  month: z.int().min(1).max(12).optional().describe('Month of enactment, 1–12.'),
  day: z.int().min(1).max(31).optional().describe('Day of the month of enactment.'),
  enacted_from: isoDateSchema.optional().describe('First enactment date, inclusive.'),
  enacted_to: isoDateSchema.optional().describe('Last enactment date, inclusive.'),
  published_from: isoDateSchema
    .optional()
    .describe('First Gazzetta Ufficiale publication date, inclusive.'),
  published_to: isoDateSchema
    .optional()
    .describe('Last Gazzetta Ufficiale publication date, inclusive.'),
  in_force_on: isoDateSchema.optional().describe('Match acts in force on this date.'),
  status: z.enum(['unamended', 'amended', 'repealed']).optional().describe('Consolidation status.'),
});
export const searchInput = searchFilters.extend({
  sort: z
    .enum(['newest', 'oldest'])
    .default('newest')
    .describe('Publication order, newest or oldest.'),
  offset: z.int().nonnegative().default(0).describe('Zero-based offset into the result set.'),
  limit: z.int().positive().default(25).describe('Requested acts per page, up to 500.'),
});

/** Search and change rows share GU coordinates. numeroAtto can be a feed row index. */
export function actFromRow(row: NormattivaSearchRow): VerifiedActIdentity {
  const coordinates = { codice_redazionale: row.codiceRedazionale, data_gu: row.dataGU };
  const type = row.denominazioneAtto?.trim(),
    label = row.descrizioneAtto?.trim();
  if (!type || !label)
    throw serializationError('A Normattiva row lacks its act type or label.', {
      reason: 'unexpected_upstream_response',
    });
  const entry = findActType(type);
  const number =
    label.match(/,\s*n\.\s*(\d+)/i)?.[1] ??
    row.numeroAttoAlfanumerico?.match(/^\d+/)?.[0] ??
    row.numeroProvvedimento?.trim();
  const components =
    row.annoProvvedimento && row.meseProvvedimento && row.giornoProvvedimento
      ? [
          row.annoProvvedimento,
          row.meseProvvedimento.padStart(2, '0'),
          row.giornoProvvedimento.padStart(2, '0'),
        ].join('-')
      : undefined;
  const enacted = isoDateSchema.safeParse(components ?? row.dataEmanazione?.slice(0, 10));
  const urn =
    entry?.urn_token && enacted.success && (number || entry.code === 'COS')
      ? `urn:nir:stato:${entry.urn_token}:${enacted.data}${number && entry.code !== 'COS' ? `;${number}` : ''}`
      : undefined;
  let title = row.titoloAtto?.trim();
  if (title?.startsWith('[') && title.endsWith(']')) title = title.slice(1, -1);
  title = title?.replace(/\s+/g, ' ').trim();
  const tail = `(${coordinates.codice_redazionale})`;
  if (title?.endsWith(tail)) title = title.slice(0, -tail.length).trimEnd();
  const eli = normattivaEli(coordinates);
  return {
    ...coordinates,
    type,
    label,
    ...(row.numeroGU ? { numero_gu: row.numeroGU } : {}),
    ...(entry ? { type_code: entry.code } : {}),
    ...(title ? { title } : {}),
    ...(number ? { number } : {}),
    ...(enacted.success ? { enacted_on: enacted.data } : {}),
    ...(urn ? { urn } : {}),
    eli,
    normattiva_url: urn ? normattivaUrnUrl(urn) : eli,
    eu_references: extractEuReferences(title ?? ''),
  };
}

/** Read the exact requested window, including offsets that straddle API pages. */
export async function searchActs(input: z.output<typeof searchInput>, signal: AbortSignal) {
  const { sort, offset, limit: requested, ...filters } = input;
  for (const key of ['query', 'title_words', 'type'] as const)
    if (!filters[key]) delete filters[key];
  const limit = Math.min(500, requested),
    notices: string[] = [];
  if (requested > limit) notices.push('Normattiva search returns at most 500 acts per page.');
  const {
    query,
    title_words,
    type,
    number,
    year,
    month,
    day,
    enacted_from,
    enacted_to,
    published_from,
    published_to,
    in_force_on,
    status,
  } = filters;
  if (
    (enacted_from && enacted_to && enacted_from > enacted_to) ||
    (published_from && published_to && published_from > published_to) ||
    (day && month && day > new Date(Date.UTC(year ?? 2000, month, 0)).getUTCDate())
  )
    throw validationError('Check the date range and the enactment day.', {
      reason: 'invalid_selection',
    });
  const actType = type ? findActType(type) : undefined;
  if (type && !actType)
    throw validationError('Unknown Italian act type.', { reason: 'unknown_act_type' });
  const api = getNormattivaClient();
  const orderType: NormattivaAdvancedSearch['orderType'] =
    sort === 'newest' ? 'recente' : 'vecchio';
  const simpleQuery = query && Object.keys(filters).length === 1 ? query : undefined;
  const advancedFilters = {
    ...(query ? { testoRicerca: query } : {}),
    ...(title_words ? { titoloRicerca: title_words } : {}),
    ...(actType ? { denominazioneAtto: actType.label } : {}),
    ...(number ? { numeroProvvedimento: number } : {}),
    ...(year ? { annoProvvedimento: year } : {}),
    ...(month ? { meseProvvedimento: month } : {}),
    ...(day ? { giornoProvvedimento: day } : {}),
    ...(enacted_from ? { dataInizioEmanazione: enacted_from } : {}),
    ...(enacted_to ? { dataFineEmanazione: enacted_to } : {}),
    ...(published_from ? { dataInizioPubProvvedimento: published_from } : {}),
    ...(published_to ? { dataFinePubProvvedimento: published_to } : {}),
    ...(in_force_on ? { vigenza: in_force_on } : {}),
    ...(status
      ? {
          classeProvvedimento: ({ unamended: '1', amended: '2', repealed: '3' } as const)[status],
        }
      : {}),
  } satisfies Omit<NormattivaAdvancedSearch, 'orderType' | 'paginazione' | 'limitaAnniVigenza'>;
  const read = (page: number) => {
    const basic = {
      orderType,
      paginazione: { paginaCorrente: page, numeroElementiPerPagina: limit },
      limitaAnniVigenza: false,
    };
    return simpleQuery
      ? api.simpleSearch({ ...basic, testoRicerca: simpleQuery }, signal)
      : api.advancedSearch({ ...basic, ...advancedFilters }, signal);
  };
  const page = Math.floor(offset / limit) + 1,
    first = await read(page);
  const total = first.numeroAttiTrovati,
    needed = Math.min(limit, Math.max(0, total - offset));
  const seen = new Set<string>();
  const checkPage = (result: NormattivaSearchPage, pageNumber: number) => {
    const expectedSize = Math.min(limit, Math.max(0, total - (pageNumber - 1) * limit));
    if (
      result.numeroAttiTrovati !== total ||
      result.listaAtti.length !== expectedSize ||
      (expectedSize > 0 && result.paginaCorrente != null && result.paginaCorrente !== pageNumber)
    )
      throw inconsistentPage();
    for (const row of result.listaAtti) {
      const key = actCoordinatesKey({
        codice_redazionale: row.codiceRedazionale,
        data_gu: row.dataGU,
      });
      if (seen.has(key)) throw inconsistentPage();
      seen.add(key);
    }
  };
  checkPage(first, page);
  const start = offset % limit;
  const rows = first.listaAtti.slice(start, start + needed);
  if (rows.length < needed) {
    const second = await read(page + 1);
    checkPage(second, page + 1);
    rows.push(...second.listaAtti.slice(0, needed - rows.length));
  }
  if (!total) {
    notices.push('Search words are Italian. Try Italian terms or widen the date filters.');
    if (type && number)
      notices.push('Retry without the type. Ordinary acts share a number series.');
  }
  const facets = (key: string) =>
    (first.facetMap?.[key] ?? []).map(({ codice, descrizione, valore }) => {
      const label =
        descrizione ||
        (key === 'codice_tipo_provvedimento'
          ? ACT_TYPES.find((type) => type.code === codice)?.label
          : undefined);
      return {
        code: codice,
        ...(label && { label }),
        ...(valore != null && { count: valore }),
      };
    });
  return {
    acts: rows.map(actFromRow),
    facets: {
      type: facets('codice_tipo_provvedimento'),
      year: facets('anno_provvedimento'),
      issuer: facets('descrizione_emettitore'),
    },
    total,
    offset,
    limit,
    sort,
    filters,
    ...(offset + rows.length < total ? { next_offset: offset + rows.length } : {}),
    notices,
    source: SOURCE,
  };
}

function inconsistentPage() {
  return serializationError('The search index returned an inconsistent page. Retry this search.', {
    reason: 'unexpected_upstream_response',
  });
}
