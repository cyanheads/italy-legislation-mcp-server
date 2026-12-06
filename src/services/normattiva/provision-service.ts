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
  selectProvision,
} from '../../domain/legal-text.js';
import { actCoordinatesKey } from '../../domain/reference.js';
import { readFreshExport } from './current-export-cache.js';
import { resolveAct } from './discovery-service.js';
import type { ProvisionInput, ProvisionOutput, ProvisionResult } from './provision-contract.js';
import { provisionUrl, readProvisionArticle } from './provision-detail.js';

const articleAbsent =
  'Call italylaw_get_act for the article outline or italylaw_list_versions for validity dates.';
const unsupportedAddress =
  'Open the official act link or use italylaw_get_act for the current outline. The requested selector could not be verified.';
const outlineGuidance =
  'Call italylaw_get_provision again with an exact comma label or an inclusive range of listed labels. Add letter for a single comma.';
const unnumberedOutlineGuidance =
  'No addressable comma labels could be verified. To read the whole article, omit outline and retry with the article only.';
const maximumWholeArticleCharacters = 12_000;

function invalidSelection(message: string) {
  return validationError(message, { reason: 'invalid_selection' });
}

function renderResult(
  tree: LegalNode,
  address: ProvisionAddress,
  outline: boolean,
  textSource: 'article' | 'current_export',
  partialGuidance?: string,
): ProvisionResult {
  const result = selectProvision(tree, address, { articleResponse: textSource === 'article' });
  if (result.status === 'unsupported_address') {
    return { address, status: 'unsupported_address', guidance: unsupportedAddress };
  }
  if (result.status !== 'found') {
    return { address, status: 'not_found', reason: result.status, guidance: articleAbsent };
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
  exactPublication: boolean,
  signal: AbortSignal,
): Promise<ProvisionResult> {
  if (date.kind === 'date' && date.as_of < act.data_gu) {
    return {
      status: 'not_found',
      address,
      reason: 'date_before_publication',
      guidance: articleAbsent,
    };
  }
  const result = await readProvisionArticle(act, address, date, today, exactPublication, signal);
  const url = provisionUrl(act, address, date);
  const link = url ? { normattiva_url: url } : {};
  const current = date.kind === 'date' && date.as_of === today;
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
      return { status: 'not_found', address, reason: 'article_absent', guidance: articleAbsent };
    case 'not_yet_in_force': {
      const retry = act.urn
        ? `Repeat italylaw_get_provision with as_of set to ${result.valid_from} or later, or set original to true.`
        : `Retry italylaw_get_provision on or after ${result.valid_from}, or open the official Normattiva act link${act.normattiva_url ? ` (${act.normattiva_url})` : ''}.`;
      return {
        status: 'not_found',
        address,
        reason: 'not_yet_in_force',
        valid_from: result.valid_from,
        scheduled: true,
        guidance: `This provision enters into force on ${result.valid_from}. ${retry}`,
      };
    }
    case 'attachment_index':
      return {
        status: 'unsupported_address',
        address,
        ...link,
        guidance:
          'Normattiva returned the attachment index for this article. Open the official Normattiva reference for the requested version.',
      };
    case 'ambiguous':
      return {
        status: 'ambiguous',
        address,
        candidates: result.candidates,
        guidance:
          'Choose the intended publication and repeat with its codice_redazionale and data_gu.',
      };
    case 'unsupported_address':
      return { status: 'unsupported_address', address, guidance: unsupportedAddress };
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
        locator.kind === 'coordinates',
        signal,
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
