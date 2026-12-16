/** @fileoverview Resolve and read the exact requested articles, commi and lettere. */

import { serviceUnavailable, validationError } from '@cyanheads/mcp-ts-core/errors';
import { parseCitation, parseProvisionAddress } from '../../domain/citations.js';
import {
  type DateSelection,
  type ISODate,
  type ProvisionAddress,
  provisionAddressSchema,
  resolveDateSelection,
  romeToday,
  SOURCE,
  type VerifiedActIdentity,
} from '../../domain/contracts.js';
import {
  type LegalNode,
  outlineCommi,
  renderLegalText,
  type SelectorAbsence,
  selectProvision,
} from '../../domain/legal-text.js';
import { actCoordinatesKey, articleApiUrn, isCodeAnnex } from '../../domain/reference.js';
import { readFreshExport } from './current-export-cache.js';
import { resolveAct } from './discovery-service.js';
import { exportFilters } from './export-filters.js';
import type { ProvisionInput, ProvisionOutput, ProvisionResult } from './provision-contract.js';
import { createArticleReader, provisionUrl } from './provision-detail.js';

const articleAbsent =
  'Call italylaw_get_act for the article outline or italylaw_list_versions for validity dates.';
const selectorAbsent: Record<SelectorAbsence, string> = {
  comma_absent:
    'No comma in this article matches the requested label or range. A range needs both endpoints printed, the first before the second. To list the printed comma labels, retry italylaw_get_provision with the same article and version, set outline to true, and omit comma and letter: a kept comma repeats selector_absent, and a kept letter fails the call with invalid_selection.',
  letter_absent:
    'The comma exists, but no letter in it carries the requested label. Retry italylaw_get_provision with the same article, comma and version and omit letter: the comma text shows its lettere. The outline lists commi, not lettere.',
  comma_repeated:
    'This article prints the requested comma label more than once, so the label selects no single comma and cannot be a range endpoint. Retry italylaw_get_provision with the same article and version and omit comma and letter to read the whole article, or select a range whose endpoints are each printed once and which spans the repeated label. The outline repeats the label, so retrying with it repeats selector_absent.',
};
// Without a URN the article service reads by, the only route ignores the date and has no original version.
const currentFormOnly =
  "Normattiva's article service returns this act's articles only in their current form";
const outlineGuidance =
  'Call italylaw_get_provision again with an exact comma label or an inclusive range of listed labels. Add letter for a single comma.';
const unnumberedOutlineGuidance =
  'No addressable comma labels could be verified. To read the whole article, omit outline and retry with the article only.';
const maximumWholeArticleCharacters = 12_000;

function invalidSelection(message: string) {
  return validationError(message, { reason: 'invalid_selection' });
}

/** A rendered selection; an unsupported address carries no guidance because every caller supplies its own. */
type Rendered =
  | Exclude<ProvisionResult, { status: 'unsupported_address' }>
  | { address: ProvisionAddress; status: 'unsupported_address' };

function renderResult(
  tree: LegalNode,
  address: ProvisionAddress,
  outline: boolean,
  textSource: 'article' | 'current_export',
  partialGuidance?: string,
): Rendered {
  const result = selectProvision(tree, address, { articleResponse: textSource === 'article' });
  if (result.status === 'unsupported_address') return { address, status: 'unsupported_address' };
  if (result.status === 'article_absent') {
    return { address, status: 'not_found', reason: 'article_absent', guidance: articleAbsent };
  }
  if (result.status === 'selector_absent') {
    return {
      address,
      status: 'not_found',
      reason: 'selector_absent',
      guidance: selectorAbsent[result.cause],
    };
  }
  const { node, nodes } = result;
  const label = node.label;
  const heading = node.heading ? { heading: node.heading } : {};
  if (outline) {
    const scope = address.comma ? { ...node, children: nodes } : node;
    const commi = outlineCommi(scope);
    return {
      address,
      status: 'outline',
      label,
      ...heading,
      commi,
      guidance: partialGuidance ?? (commi.length ? outlineGuidance : unnumberedOutlineGuidance),
      ...(partialGuidance && { partial: true }),
    };
  }
  const text_markdown = nodes.map(renderLegalText).join('\n\n');
  if (!address.comma && text_markdown.length > maximumWholeArticleCharacters) {
    const commi = outlineCommi(node);
    if (commi.length > 1) {
      return { address, status: 'outline', label, ...heading, commi, guidance: outlineGuidance };
    }
  }
  return { address, status: 'found', label, ...heading, text_markdown, text_source: textSource };
}

async function readOne(
  act: VerifiedActIdentity,
  address: ProvisionAddress,
  date: DateSelection,
  today: ISODate,
  outline: boolean,
  readArticle: ReturnType<typeof createArticleReader>,
): Promise<ProvisionResult> {
  const readsVersions = articleApiUrn(act) !== undefined;
  if (date.kind === 'date' && date.as_of < act.data_gu) {
    return {
      status: 'not_found',
      address,
      reason: 'date_before_publication',
      guidance: readsVersions
        ? `This act was published on ${act.data_gu}, after the requested as_of date. Repeat italylaw_get_provision with as_of on or after ${act.data_gu}.`
        : `This act was published on ${act.data_gu}, after the requested date. ${currentFormOnly}, so repeat italylaw_get_provision without a date to read its current text.`,
    };
  }
  const result = await readArticle(address);
  const url = provisionUrl(act, address, date);
  const link = url ? { normattiva_url: url } : {};
  const current = date.kind === 'date' && date.as_of === today;
  const actLink = `the official Normattiva act link${act.normattiva_url ? ` (${act.normattiva_url})` : ''}`;
  const fragmentGuidance = current
    ? 'Normattiva may have returned only the first fragment. Call italylaw_get_act for the full current article.'
    : 'Normattiva may have returned only the first fragment. Open the official Normattiva reference for the requested version.';
  const fragmentUnavailable: ProvisionResult = {
    status: 'unsupported_address',
    address,
    guidance: fragmentGuidance,
    ...link,
  };
  const fromCurrentExport = (confirmMissing = false): ProvisionResult | undefined => {
    if (!current) return;
    const cached = readFreshExport(act, today)?.document;
    if (!cached || actCoordinatesKey(cached.identity) !== actCoordinatesKey(act)) return;
    const recovered = renderResult(cached.tree, address, outline, 'current_export');
    if (recovered.status === 'found') return { ...recovered, ...link };
    if (recovered.status === 'outline') return recovered;
    if (
      confirmMissing &&
      recovered.status === 'not_found' &&
      recovered.reason === 'selector_absent'
    )
      return recovered;
    return;
  };
  switch (result.status) {
    case 'article': {
      const partialOutline = result.possiblyPartial && !address.comma;
      const rendered = renderResult(
        result.tree,
        address,
        outline || partialOutline,
        'article',
        partialOutline ? fragmentGuidance : undefined,
      );
      if (partialOutline && rendered.status === 'outline') {
        return fromCurrentExport() ?? { ...rendered, ...link };
      }
      if (
        result.possiblyPartial &&
        (rendered.status === 'not_found' || rendered.status === 'unsupported_address')
      ) {
        return fromCurrentExport(true) ?? fragmentUnavailable;
      }
      if (rendered.status === 'unsupported_address') {
        return {
          ...rendered,
          ...link,
          guidance:
            'No addressable comma labels could be verified. To read the whole article, retry italylaw_get_provision with the same article and version, omit the comma and letter selectors, and leave outline off.',
        };
      }
      if (rendered.status !== 'found') return rendered;
      const { valid_from } = result.validity;
      return {
        ...rendered,
        ...result.validity,
        ...(valid_from && { scheduled: valid_from > today }),
        ...link,
      };
    }
    case 'article_absent':
      return {
        status: 'not_found',
        address,
        reason: 'article_absent',
        guidance:
          address.annex === undefined || isCodeAnnex(act, address.annex)
            ? articleAbsent
            : `Annex numbers follow the order of the act's attachments on Normattiva, so after an unnumbered one such as an index, each annex sits above its printed number. If ${address.annex} is the printed number, retry with annex ${address.annex + 1}. Otherwise call italylaw_get_act for the article outline or italylaw_list_versions for validity dates.`,
      };
    case 'not_yet_in_force': {
      const retry = readsVersions
        ? `Repeat italylaw_get_provision with as_of set to ${result.valid_from} or later, or set original to true.`
        : `${currentFormOnly}, so its text cannot be read through this server before that date, whichever date the request asks for. Repeat the call without a date on or after ${result.valid_from} (Rome date), or open ${actLink}.`;
      return {
        status: 'not_found',
        address,
        reason: 'not_yet_in_force',
        valid_from: result.valid_from,
        scheduled: true,
        guidance: `This provision enters into force on ${result.valid_from}. ${retry}`,
      };
    }
    case 'not_yet_readable':
      return {
        status: 'unsupported_address',
        address,
        guidance: `This provision enters into force on ${result.valid_from}. ${currentFormOnly}, so the text in force on the requested date can be read from ${result.valid_from} (Rome date). Repeat this call on or after that date, or open ${actLink}.`,
      };
    case 'attachment_index': {
      const next = address.annex === undefined ? '' : ` ${address.annex + 1}`;
      return {
        status: 'unsupported_address',
        address,
        ...link,
        guidance: `This annex is the act's attachment index, which Normattiva counts as an annex of its own. The annexes it lists come after it, usually from annex${next}: retry italylaw_get_provision with that number, or open the official Normattiva reference for the requested version.`,
      };
    }
    case 'ambiguous':
      return {
        status: 'ambiguous',
        address,
        candidates: result.candidates,
        guidance:
          'Choose the intended publication and repeat with its codice_redazionale and data_gu.',
      };
    case 'unsupported_address': {
      const official = url ? 'the official Normattiva reference in normattiva_url' : actLink;
      let guidance: string;
      if (current) {
        guidance = exportFilters(act)
          ? `Normattiva's article service could not return this address. Call italylaw_get_act for the current outline and pass the path that holds the provision as part, or open ${official}.`
          : `Normattiva's article service could not return this address. Open ${official}.`;
      } else if (readsVersions) {
        guidance =
          "Normattiva's article service could not return this address for the requested version. Open the official Normattiva reference in normattiva_url, which keeps the requested version.";
      } else {
        const version =
          date.kind === 'original'
            ? 'its original text'
            : 'the text in force on the requested date';
        guidance = `${currentFormOnly}, so ${version} cannot be read through this server. Open ${official}${url ? ', which keeps the requested version' : ''}.`;
      }
      return { status: 'unsupported_address', address, ...link, guidance };
    }
    case 'unverified_fragment':
      return fromCurrentExport(true) ?? fragmentUnavailable;
    case 'upstream_refused':
      return (
        fromCurrentExport() ?? {
          ...result,
          address,
          ...link,
          guidance:
            'Retry the requested version after the indicated wait or open its official Normattiva reference.',
        }
      );
  }
}

/** Read an ordered prefix within the call budget. Caller cancellation always propagates. */
export async function getProvision(
  input: ProvisionInput,
  caller: AbortSignal,
): Promise<ProvisionOutput> {
  caller.throwIfAborted();
  const today = romeToday();
  const locator = parseCitation(input.act);
  const embedded =
    locator.kind === 'coordinates' || locator.kind === 'citation' ? locator : undefined;
  const date_selection = resolveDateSelection(input, embedded?.date_selection, today);
  const originalSelectors =
    input.provisions ?? (embedded?.provision ? [embedded.provision] : undefined);
  const addresses = originalSelectors?.slice(0, 10).map((selector) => {
    const address =
      typeof selector === 'string'
        ? parseProvisionAddress(selector)
        : provisionAddressSchema.safeParse(selector).data;
    if (!address)
      throw invalidSelection(
        'Each provision must identify an article and use a valid comma or letter selector.',
      );
    if (input.outline && address.letter)
      throw invalidSelection('Omit the letter selector to list the surrounding comma outline.');
    if (address.annex === undefined && embedded?.annex !== undefined)
      return { ...address, annex: embedded.annex };
    return address;
  });

  const deadline = AbortSignal.timeout(50_000);
  const signal = AbortSignal.any([caller, deadline]);
  const resolved = await resolveAct(input.act, signal).catch((error: unknown) => {
    caller.throwIfAborted();
    if (!deadline.aborted || error !== deadline.reason) throw error;
    throw serviceUnavailable('Normattiva did not resolve the act within the call deadline.', {
      reason: 'upstream_unavailable',
      retryable: true,
    });
  });
  if (resolved.status !== 'found') {
    return {
      ...(resolved.status === 'not_found' && { found: false as const }),
      guidance: resolved.guidance,
      ...(resolved.candidates && { candidates: resolved.candidates }),
      source: SOURCE,
    };
  }
  if (!originalSelectors || !addresses) {
    throw invalidSelection('Supply provisions or an act citation that includes an article.');
  }
  const readArticle = createArticleReader(resolved.act, date_selection, today, signal);
  const results: ProvisionResult[] = [];
  for (const address of addresses) {
    caller.throwIfAborted();
    if (deadline.aborted) break;
    try {
      const result = await readOne(
        resolved.act,
        address,
        date_selection,
        today,
        input.outline ?? false,
        readArticle,
      );
      signal.throwIfAborted();
      results.push(result);
    } catch (error) {
      caller.throwIfAborted();
      if (!deadline.aborted || error !== deadline.reason) throw error;
      break;
    }
  }
  caller.throwIfAborted();
  const unprocessed = originalSelectors.slice(results.length);
  return {
    act: resolved.act,
    date_selection,
    results,
    unprocessed,
    notices: unprocessed.length
      ? [
          'Resubmit the unprocessed selectors with the same act and version to italylaw_get_provision.',
        ]
      : [],
    source: SOURCE,
  };
}
