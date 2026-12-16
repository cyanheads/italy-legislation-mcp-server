/** @fileoverview Resolve Italian citations against verified Normattiva publication identities. */

import { serializationError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { z } from 'zod';
import { type ParsedCitation, parseCitation } from '../../domain/citations.js';
import {
  type ActCoordinates,
  type ActRef,
  type CitationMissReason,
  type CitationResolution,
  SOURCE,
  type VerifiedActIdentity,
} from '../../domain/contracts.js';
import {
  actCoordinatesKey,
  CONSTITUTION,
  isConstitution,
  resolvePrintedAnnex,
} from '../../domain/reference.js';
import { actFromDetail } from './act-from-detail.js';
import { getNormattivaClient } from './normattiva-client.js';
import { searchActs, type searchInput } from './search-acts.js';

type ExactAct = Extract<ParsedCitation, { kind: 'citation' }>;
type ActLocator = Extract<ParsedCitation, { kind: 'coordinates' | 'citation' }>;
type WithoutCitation<T> = T extends unknown ? Omit<T, 'citation'> : never;
type Resolution = WithoutCitation<CitationResolution>;
type SearchWindow = z.output<typeof searchInput>;

type MissReason = Exclude<CitationMissReason, 'cited_type_mismatch'>;

const missGuidance: Record<MissReason, string> = {
  unknown_act:
    'No matching act was found in Normattiva. Try italylaw_search_acts with the act number, year, or title keywords.',
  unrecognized_citation:
    'The citation could not be parsed. Check citation syntax with italylaw_list_reference, or pass Gazzetta coordinates.',
  unsupported_identifier:
    'This identifier format is not supported. Use a URN:NIR, ELI, Normattiva or Gazzetta Ufficiale URL, Italian citation, or Gazzetta coordinates; see italylaw_list_reference for supported formats.',
};
const candidateGuidance =
  'Select one candidate and retry using its codice_redazionale and data_gu.';

/** Maximum number of citation resolutions attempted per request. */
export const CITATION_BATCH_LIMIT = 25;

function miss(reason: MissReason): Resolution {
  return { status: 'not_found', found: false, reason, guidance: missGuidance[reason] };
}

function resultFor(candidates: VerifiedActIdentity[]): Resolution {
  const distinct = [...new Map(candidates.map((act) => [actCoordinatesKey(act), act])).values()];
  if (!distinct.length) return miss('unknown_act');
  const [act] = distinct;
  if (distinct.length === 1 && act) {
    return {
      status: 'found',
      act,
      act_ref: { codice_redazionale: act.codice_redazionale, data_gu: act.data_gu },
    };
  }
  return { status: 'ambiguous', candidates: distinct, guidance: candidateGuidance };
}

async function searchMatches(
  filters: Omit<SearchWindow, 'limit' | 'offset' | 'sort'>,
  matches: (act: VerifiedActIdentity) => boolean,
  signal: AbortSignal,
  stopOnMatch = false,
): Promise<VerifiedActIdentity[]> {
  const candidates: VerifiedActIdentity[] = [];
  let nextOffset: number | undefined = 0;
  while (nextOffset !== undefined) {
    signal.throwIfAborted();
    const result = await searchActs(
      { ...filters, sort: 'newest', limit: 500, offset: nextOffset },
      signal,
    );
    candidates.push(...result.acts.filter(matches));
    if (stopOnMatch && candidates.length) break;
    nextOffset = result.next_offset;
  }
  return candidates;
}

async function byCoordinates(
  coordinates: ActCoordinates,
  signal: AbortSignal,
): Promise<Resolution> {
  const isExact = (act: ActCoordinates) =>
    actCoordinatesKey(act) === actCoordinatesKey(coordinates);
  const candidates = await searchMatches(
    {
      query: coordinates.codice_redazionale,
      published_from: coordinates.data_gu,
      published_to: coordinates.data_gu,
    },
    isExact,
    signal,
    true,
  );
  if (candidates.length) return resultFor(candidates);

  // Article 1 is used only to obtain metadata for the exact publication.
  const detail = await getNormattivaClient().detailCoordinates(
    {
      dataGU: coordinates.data_gu,
      codiceRedazionale: coordinates.codice_redazionale,
      idArticolo: 1,
      sottoArticolo: 1,
      sottoArticolo1: 0,
    },
    signal,
  );
  if (detail.status === 'found') {
    return resultFor([{ ...actFromDetail(detail.act, coordinates), ...coordinates }]);
  }
  if (detail.status === 'ambiguous') {
    const exact = detail.candidates
      .map((candidate) => actFromDetail(candidate))
      .filter((act): act is VerifiedActIdentity =>
        Boolean(
          act.codice_redazionale &&
            act.data_gu &&
            isExact({
              codice_redazionale: act.codice_redazionale,
              data_gu: act.data_gu,
            }),
        ),
      );
    if (exact.length) return resultFor(exact);
    throw serializationError(
      'Normattiva could not verify the requested publication in its candidate list.',
      {
        reason: 'unexpected_upstream_response',
      },
    );
  }
  if (detail.status === 'not_found' && detail.reason === 'unknown_act') return miss('unknown_act');
  throw serviceUnavailable('Normattiva could not provide metadata for the requested publication.', {
    reason: 'upstream_unavailable',
    retryable: true,
  });
}

function matchesEnactment(
  act: VerifiedActIdentity,
  locator: Pick<ExactAct, 'number' | 'year' | 'enacted_on'>,
): boolean {
  return (
    (locator.number === undefined || act.number?.replace(/^0+(?=\d)/, '') === locator.number) &&
    (locator.enacted_on
      ? act.enacted_on === locator.enacted_on
      : Number(act.enacted_on?.slice(0, 4)) === locator.year)
  );
}

async function byCitation(locator: ExactAct, signal: AbortSignal): Promise<Resolution> {
  const number = locator.number === undefined ? undefined : Number(locator.number);
  if (number !== undefined && (!Number.isSafeInteger(number) || number > 2_147_483_647))
    return miss('unknown_act');
  const { type, enacted_on: enacted, year, alternate_year: alternateYear } = locator;
  if (
    type?.code === CONSTITUTION.type_code &&
    number === undefined &&
    year === Number(CONSTITUTION.enacted_on.slice(0, 4)) &&
    (enacted === undefined || enacted === CONSTITUTION.enacted_on)
  ) {
    return resultFor(
      await searchMatches(
        {
          type: type.code,
          published_from: CONSTITUTION.coordinates.data_gu,
          published_to: CONSTITUTION.coordinates.data_gu,
        },
        (act) => isConstitution(act.type_code, act) && matchesEnactment(act, locator),
        signal,
      ),
    );
  }
  const years = alternateYear === undefined ? [year] : [year, alternateYear];
  const filters = {
    ...(number === undefined ? {} : { number }),
    ...(enacted && { month: Number(enacted.slice(5, 7)), day: Number(enacted.slice(8, 10)) }),
  };
  const candidates: VerifiedActIdentity[] = [];
  for (const candidateYear of years) {
    const enactment = { ...locator, year: candidateYear };
    candidates.push(
      ...(await searchMatches(
        { ...filters, year: candidateYear, ...(type && { type: type.code }) },
        (act) => matchesEnactment(act, enactment) && (!type || act.type_code === type.code),
        signal,
      )),
    );
  }
  if (candidates.length || !type || number === undefined) return resultFor(candidates);
  const alternatives: VerifiedActIdentity[] = [];
  for (const candidateYear of years) {
    const enactment = { number: String(number), year: candidateYear };
    alternatives.push(
      ...(await searchMatches(
        { year: candidateYear, number },
        (act) =>
          Boolean(act.type_code && act.type_code !== type.code && matchesEnactment(act, enactment)),
        signal,
      )),
    );
  }
  if (!alternatives.length) return miss('unknown_act');
  return {
    status: 'not_found',
    found: false,
    reason: 'cited_type_mismatch',
    guidance:
      'The act type does not match the verified number and year. Check the citation and choose the correct publication.',
    candidates: [...new Map(alternatives.map((act) => [actCoordinatesKey(act), act])).values()],
  };
}

function findAct(locator: ActLocator, signal: AbortSignal): Promise<Resolution> {
  return locator.kind === 'coordinates'
    ? byCoordinates(locator.coordinates, signal)
    : byCitation(locator, signal);
}

function withSelectors(
  citation: string,
  locator: ActLocator,
  result: Resolution,
): { resolution: CitationResolution; unshiftedPrintedAnnex?: number } {
  if (result.status !== 'found') return { resolution: { citation, ...result } };
  let { provision } = locator;
  let unshiftedPrintedAnnex: number | undefined;
  if (provision?.annex !== undefined) {
    const printed = locator.printedAnnex === true;
    const { annex, shifted } = resolvePrintedAnnex(result.act, provision.annex, printed);
    if (annex !== undefined && annex !== provision.annex) {
      provision = { ...provision, annex };
    }
    if (printed && !shifted) unshiftedPrintedAnnex = provision.annex;
  }
  return {
    resolution: {
      citation,
      ...result,
      ...(provision && { provision }),
      ...(locator.date_selection && { date_selection: locator.date_selection }),
    },
    ...(unshiftedPrintedAnnex !== undefined && { unshiftedPrintedAnnex }),
  };
}

/** Resolve an exact publication or citation under the caller's deadline. */
export async function resolveAct(ref: ActRef, signal: AbortSignal): Promise<CitationResolution> {
  signal.throwIfAborted();
  const locator = parseCitation(ref);
  const citation = typeof ref === 'string' ? ref : `${ref.codice_redazionale} (${ref.data_gu})`;
  if (locator.kind === 'coordinates' || locator.kind === 'citation') {
    return withSelectors(citation, locator, await findAct(locator, signal)).resolution;
  }
  return { citation, ...miss(locator.kind) };
}

/** Resolve a paced batch in input order, returning the exact suffix after the cap or deadline. */
export async function lookupCitations(citations: string[], caller: AbortSignal) {
  const deadline = AbortSignal.timeout(50_000);
  const signal = AbortSignal.any([caller, deadline]);
  const resolved = new Map<string, Resolution>();
  const results: CitationResolution[] = [];
  const notices: string[] = [];
  const deferredByCap = citations.length - CITATION_BATCH_LIMIT;
  const batch = deferredByCap > 0 ? citations.slice(0, CITATION_BATCH_LIMIT) : citations;
  for (const citation of batch) {
    caller.throwIfAborted();
    if (deadline.aborted) break;
    const locator = parseCitation(citation);
    if (locator.kind !== 'coordinates' && locator.kind !== 'citation') {
      results.push({ citation, ...miss(locator.kind) });
      continue;
    }
    const key =
      locator.kind === 'coordinates'
        ? actCoordinatesKey(locator.coordinates)
        : JSON.stringify([
            locator.type?.code,
            locator.number,
            locator.year,
            locator.enacted_on,
            locator.alternate_year,
          ]);
    try {
      const result = resolved.get(key) ?? (await findAct(locator, signal));
      signal.throwIfAborted();
      resolved.set(key, result);
      const { resolution, unshiftedPrintedAnnex } = withSelectors(citation, locator, result);
      results.push(resolution);
      if (result.status === 'found' && unshiftedPrintedAnnex !== undefined) {
        const notice = `No printed-annex offset is recorded for ${result.act.label}; allegato ${unshiftedPrintedAnnex} was treated as attachment position ${unshiftedPrintedAnnex}.`;
        if (!notices.includes(notice)) notices.push(notice);
      }
      if (
        result.status === 'found' &&
        locator.kind === 'citation' &&
        locator.type?.code === 'PRD' &&
        locator.number === '1398' &&
        locator.year === 1930 &&
        locator.annex === 1
      ) {
        const notice =
          'Normattiva may refuse dated and original detail API requests for Codice penale annex 1. The returned act link opens the official publication.';
        if (!notices.includes(notice)) notices.push(notice);
      }
    } catch (error) {
      caller.throwIfAborted();
      if (!deadline.aborted || error !== deadline.reason) throw error;
      break;
    }
  }
  caller.throwIfAborted();
  const unprocessed = citations.slice(results.length);
  if (deferredByCap > 0) {
    notices.push(
      `Citations deferred by the per-call cap of ${CITATION_BATCH_LIMIT}: ${deferredByCap}. Resubmit the unprocessed citations to italylaw_lookup_citation.`,
    );
  } else if (unprocessed.length) {
    notices.push('Resubmit the unprocessed citations to italylaw_lookup_citation.');
  }
  return { results, unprocessed, notices, source: SOURCE };
}
