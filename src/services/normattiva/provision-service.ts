/** @fileoverview Resolve and read the exact requested articles, commi and lettere. */

import { serviceUnavailable, validationError } from '@cyanheads/mcp-ts-core/errors';
import { parseCitation, parseProvisionSelector } from '../../domain/citations.js';
import {
  type DateSelection,
  type ISODate,
  type ProvisionAddress,
  parseArticleNumber,
  provisionAddressSchema,
  resolveDateSelection,
  romeToday,
  SOURCE,
  type VerifiedActIdentity,
} from '../../domain/contracts.js';
import {
  type LegalNode,
  outlineCommi,
  printedAnnexNumber,
  renderLegalText,
  type SelectorAbsence,
  selectProvision,
} from '../../domain/legal-text.js';
import {
  actCoordinatesKey,
  articleApiUrn,
  isCodeAnnex,
  resolvePrintedAnnex,
} from '../../domain/reference.js';
import { readFreshExport } from './current-export-cache.js';
import { resolveAct } from './discovery-service.js';
import { exportFilters } from './export-filters.js';
import type { ProvisionInput, ProvisionOutput, ProvisionResult } from './provision-contract.js';
import { createArticleReader, provisionUrl } from './provision-detail.js';

const articleAbsent =
  'Call italylaw_get_act for the article outline or italylaw_list_versions for the amending acts that changed the text.';
const selectorAbsent: Record<SelectorAbsence, string> = {
  comma_absent:
    'No comma in this article matches the requested label or range. A range needs both endpoints printed, the first before the second. To list the printed comma labels, retry italylaw_get_provision with the same article and version, set outline to true, and omit comma and letter: a kept comma repeats selector_absent, and a kept letter fails the call with invalid_selection.',
  letter_absent:
    'The comma exists, but no letter in it carries the requested label. Retry italylaw_get_provision with the same article, comma and version and omit letter: the comma text shows its lettere. The outline lists commi, not lettere.',
  comma_repeated:
    'This article prints the requested comma label more than once, so the label selects no single comma and cannot be a range endpoint. Retry italylaw_get_provision with the same article and version and omit comma and letter to read the whole article, or select a range whose endpoints are each printed once and which spans the repeated label. The outline repeats the label, so retrying with it repeats selector_absent.',
};
// Without a URN the article service reads by, the coordinates route serves only current and original forms, not arbitrary as_of dates.
const currentAndOriginalOnly =
  "Normattiva's article service returns this act's articles only in their current and original forms";
const outlineGuidance =
  'Call italylaw_get_provision again with an exact comma label or an inclusive range of listed labels. Add letter for a single comma.';
const unnumberedOutlineGuidance =
  'No addressable comma labels could be verified. To read the whole article, omit outline and retry with the article only.';
const maximumWholeArticleCharacters = 12_000;

function invalidSelection(message: string) {
  return validationError(message, { reason: 'invalid_selection' });
}

type StructuredSelector = Exclude<NonNullable<ProvisionInput['provisions']>[number], string>;

interface SelectedProvision {
  address: ProvisionAddress;
  printedAnnex: boolean;
}

interface ReadOutcome {
  printedHeading?: number;
  result: ProvisionResult;
}

/** Omit exact empty optional strings on a shallow copy so Zod v4 leaves those keys absent and caller input stays intact. */
function omitBlankOptionalFields(selector: StructuredSelector): StructuredSelector {
  const { suffix, comma, letter, ...rest } = selector;
  return {
    ...rest,
    ...(suffix !== '' && suffix !== undefined ? { suffix } : {}),
    ...(comma !== '' && comma !== undefined ? { comma } : {}),
    ...(letter !== '' && letter !== undefined ? { letter } : {}),
  };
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
  options?: { codeAnnex?: boolean; partialGuidance?: string },
): Rendered {
  const result = selectProvision(tree, address, {
    articleResponse: textSource === 'article',
    ...(options?.codeAnnex && { codeAnnex: true }),
  });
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
  const partialGuidance = options?.partialGuidance;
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
  shifted: boolean,
): Promise<ReadOutcome> {
  const readsVersions = articleApiUrn(act) !== undefined;
  if (date.kind === 'date' && date.as_of < act.data_gu) {
    return {
      result: {
        status: 'not_found',
        address,
        reason: 'date_before_publication',
        guidance: readsVersions
          ? `This act was published on ${act.data_gu}, after the requested as_of date. Repeat italylaw_get_provision with as_of on or after ${act.data_gu}.`
          : `This act was published on ${act.data_gu}, after the requested date. ${currentAndOriginalOnly}, so repeat italylaw_get_provision without a date for its current text, or set original to true.`,
      },
    };
  }
  const result = await readArticle(address);
  const url = provisionUrl(act, address, date);
  const link = url ? { normattiva_url: url } : {};
  const bareDecimal = parseArticleNumber(address.article)?.decimal !== undefined;
  const current = date.kind === 'date' && date.as_of === today;
  const actLink = `the official Normattiva act link${act.normattiva_url ? ` (${act.normattiva_url})` : ''}`;
  const fragmentGuidance = current
    ? 'Normattiva may have returned only the first fragment. Call italylaw_get_act for the full current article.'
    : bareDecimal
      ? 'Normattiva may have returned only the first fragment. Open the official Normattiva act link to find the requested version.'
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
    const recovered = renderResult(cached.tree, address, outline, 'current_export', {
      codeAnnex: address.annex !== undefined && isCodeAnnex(act, address.annex),
    });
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
      const printedHeading = printedAnnexNumber(result.tree);
      const headingMeta = printedHeading === undefined ? {} : { printedHeading };
      if (result.unarticledAnnex) {
        if (address.comma || address.letter) {
          return {
            ...headingMeta,
            result: {
              status: 'unsupported_address',
              address,
              ...link,
              guidance:
                'This annex has no numbered articles or commi. Retry italylaw_get_provision with article "1" and omit comma and letter, or open the official Normattiva reference.',
            },
          };
        }
        if (outline) {
          return {
            ...headingMeta,
            result: {
              address,
              status: 'outline',
              label: result.unarticledAnnex.label,
              commi: [],
              guidance: unnumberedOutlineGuidance,
              ...link,
            },
          };
        }
        const { valid_from } = result.validity;
        return {
          ...headingMeta,
          result: {
            address,
            status: 'found',
            label: result.unarticledAnnex.label,
            text_markdown: renderLegalText(result.tree),
            text_source: 'article',
            ...result.validity,
            ...(valid_from && { scheduled: valid_from > today }),
            ...link,
          },
        };
      }
      const partialOutline = result.possiblyPartial && !address.comma;
      const rendered = renderResult(
        result.tree,
        address,
        outline || partialOutline,
        'article',
        partialOutline ? { partialGuidance: fragmentGuidance } : undefined,
      );
      if (partialOutline && rendered.status === 'outline') {
        return { ...headingMeta, result: fromCurrentExport() ?? { ...rendered, ...link } };
      }
      if (
        result.possiblyPartial &&
        (rendered.status === 'not_found' || rendered.status === 'unsupported_address')
      ) {
        return { ...headingMeta, result: fromCurrentExport(true) ?? fragmentUnavailable };
      }
      if (rendered.status === 'unsupported_address') {
        return {
          ...headingMeta,
          result: {
            ...rendered,
            ...link,
            guidance:
              'No addressable comma labels could be verified. To read the whole article, retry italylaw_get_provision with the same article and version, omit the comma and letter selectors, and leave outline off.',
          },
        };
      }
      if (rendered.status !== 'found') return { ...headingMeta, result: rendered };
      const { valid_from } = result.validity;
      return {
        ...headingMeta,
        result: {
          ...rendered,
          ...result.validity,
          ...(valid_from && { scheduled: valid_from > today }),
          ...link,
        },
      };
    }
    case 'article_absent':
      return {
        result: {
          status: 'not_found',
          address,
          reason: 'article_absent',
          guidance:
            address.annex !== undefined &&
            result.ownPublication &&
            !isCodeAnnex(act, address.annex) &&
            !shifted
              ? `Annex numbers follow the order of the act's attachments on Normattiva, so after an unnumbered one such as an index, each annex sits above its printed number. If ${address.annex} is the printed number, retry with annex ${address.annex + 1}. Otherwise call italylaw_get_act for the article outline or italylaw_list_versions for the amending acts that changed the text.`
              : articleAbsent,
        },
      };
    case 'not_yet_in_force': {
      const retry = readsVersions
        ? `Repeat italylaw_get_provision with as_of set to ${result.valid_from} or later, or set original to true.`
        : `${currentAndOriginalOnly}, so the text in force cannot be read through this server before that date. Set original to true to read the published text now, repeat the call without a date on or after ${result.valid_from} (Rome date), or open ${actLink}.`;
      return {
        result: {
          status: 'not_found',
          address,
          reason: 'not_yet_in_force',
          valid_from: result.valid_from,
          scheduled: true,
          guidance: `This provision enters into force on ${result.valid_from}. ${retry}`,
        },
      };
    }
    case 'not_yet_readable':
      return {
        result: {
          status: 'unsupported_address',
          address,
          guidance: `This provision enters into force on ${result.valid_from}. ${currentAndOriginalOnly}, so the text in force on the requested date can be read from ${result.valid_from} (Rome date). Set original to true to read the published text now, repeat this call on or after that date, or open ${actLink}.`,
        },
      };
    case 'attachment_index': {
      const next = address.annex === undefined ? '' : ` ${address.annex + 1}`;
      const reference = bareDecimal
        ? 'open the official Normattiva act link'
        : 'open the official Normattiva reference for the requested version';
      return {
        result: {
          status: 'unsupported_address',
          address,
          ...link,
          guidance: `This annex is the act's attachment index, which Normattiva counts as an annex of its own. The annexes it lists come after it, usually from annex${next}: retry italylaw_get_provision with that number, or ${reference}.`,
        },
      };
    }
    case 'ambiguous':
      return {
        result: {
          status: 'ambiguous',
          address,
          candidates: result.candidates,
          guidance:
            'Choose the intended publication and repeat with its codice_redazionale and data_gu.',
        },
      };
    case 'unsupported_address': {
      const official = url
        ? bareDecimal
          ? 'the official Normattiva act link in normattiva_url'
          : 'the official Normattiva reference in normattiva_url'
        : actLink;
      const officialVersion =
        url && !bareDecimal
          ? 'the official Normattiva reference in normattiva_url, which keeps the requested version'
          : official;
      let guidance: string;
      if (current) {
        guidance = exportFilters(act)
          ? `Normattiva's article service could not return this address. Call italylaw_get_act for the current outline and pass the path that holds the provision as part, or open ${official}.`
          : `Normattiva's article service could not return this address. Open ${official}.`;
      } else if (readsVersions) {
        guidance = bareDecimal
          ? `Normattiva's article service could not return this bare-decimal article for the requested version. Open ${officialVersion}.`
          : `Normattiva's article service could not return this address for the requested version. Open ${officialVersion}.`;
      } else if (date.kind === 'original') {
        guidance = `Normattiva's article service could not read this address in its original form via coordinates. Open ${officialVersion}.`;
      } else {
        guidance = `${currentAndOriginalOnly}, so the text in force on the requested date cannot be read through this server. Set original to true to read the published text, or open ${officialVersion}.`;
      }
      return { result: { status: 'unsupported_address', address, ...link, guidance } };
    }
    case 'unverified_fragment':
      return { result: fromCurrentExport(true) ?? fragmentUnavailable };
    case 'upstream_refused':
      return {
        result: fromCurrentExport() ?? {
          ...result,
          address,
          ...link,
          guidance: bareDecimal
            ? 'Retry the requested version after the indicated wait or open the official Normattiva act link.'
            : 'Retry the requested version after the indicated wait or open its official Normattiva reference.',
        },
      };
  }
}

function formatPrintedAnnexSelector(address: ProvisionAddress): string {
  const parts = [
    address.suffix ? `art. ${address.article}-${address.suffix}` : `art. ${address.article}`,
  ];
  if (address.comma !== undefined) parts.push(`comma ${address.comma}`);
  if (address.letter !== undefined) parts.push(`lettera ${address.letter}`);
  if (address.annex !== undefined) parts.push(`allegato ${address.annex}`);
  return parts.join(', ');
}

/** Read an ordered prefix within the call budget. Caller cancellation always propagates. */
export async function getProvision(
  input: ProvisionInput,
  caller: AbortSignal,
): Promise<ProvisionOutput> {
  caller.throwIfAborted();
  const today = romeToday();
  // Read raw annex/printedAnnex directly because resolveAct() already shifts provision.annex.
  const locator = parseCitation(input.act);
  const embedded =
    locator.kind === 'coordinates' || locator.kind === 'citation' ? locator : undefined;
  const date_selection = resolveDateSelection(input, embedded?.date_selection, today);
  const embeddedSelector =
    embedded?.provision && embedded.printedAnnex && embedded.provision.annex !== undefined
      ? formatPrintedAnnexSelector(embedded.provision)
      : embedded?.provision;
  const originalSelectors = input.provisions ?? (embeddedSelector ? [embeddedSelector] : undefined);
  let selected: SelectedProvision[] | undefined;
  if (input.provisions) {
    selected = input.provisions.slice(0, 10).map((selector) => {
      const parsed = typeof selector === 'string' ? parseProvisionSelector(selector) : undefined;
      const address =
        typeof selector === 'string'
          ? parsed?.address
          : provisionAddressSchema.safeParse(omitBlankOptionalFields(selector)).data;
      if (!address)
        throw invalidSelection(
          'Each provision must identify an article and use a valid comma or letter selector.',
        );
      if (input.outline && address.letter)
        throw invalidSelection('Omit the letter selector to list the surrounding comma outline.');
      if (address.annex === undefined && embedded?.annex !== undefined) {
        return {
          address: { ...address, annex: embedded.annex },
          printedAnnex: embedded.printedAnnex === true,
        };
      }
      return { address, printedAnnex: parsed?.printedAnnex ?? false };
    });
  } else if (embedded?.provision) {
    if (input.outline && embedded.provision.letter)
      throw invalidSelection('Omit the letter selector to list the surrounding comma outline.');
    selected = [{ address: embedded.provision, printedAnnex: embedded.printedAnnex === true }];
  }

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
      ...(resolved.status === 'not_found' && { found: false as const, reason: resolved.reason }),
      guidance: resolved.guidance,
      ...(resolved.candidates && { candidates: resolved.candidates }),
      source: SOURCE,
    };
  }
  if (!originalSelectors || !selected) {
    throw invalidSelection('Supply provisions or an act citation that includes an article.');
  }
  const readArticle = createArticleReader(resolved.act, date_selection, today, signal);
  const results: ProvisionResult[] = [];
  const unshiftedAnnexes = new Map<number, Set<number>>();
  for (const entry of selected) {
    caller.throwIfAborted();
    if (deadline.aborted) break;
    const { annex, shifted } = resolvePrintedAnnex(
      resolved.act,
      entry.address.annex,
      entry.printedAnnex,
    );
    const address =
      annex !== undefined && annex !== entry.address.annex
        ? { ...entry.address, annex }
        : entry.address;
    try {
      const outcome = await readOne(
        resolved.act,
        address,
        date_selection,
        today,
        input.outline ?? false,
        readArticle,
        shifted,
      );
      signal.throwIfAborted();
      results.push(outcome.result);
      if (entry.printedAnnex && !shifted && address.annex !== undefined) {
        let headings = unshiftedAnnexes.get(address.annex);
        if (!headings) {
          headings = new Set<number>();
          unshiftedAnnexes.set(address.annex, headings);
        }
        if (outcome.printedHeading !== undefined) headings.add(outcome.printedHeading);
      }
    } catch (error) {
      caller.throwIfAborted();
      if (!deadline.aborted || error !== deadline.reason) throw error;
      break;
    }
  }
  caller.throwIfAborted();
  const unprocessed = originalSelectors.slice(results.length);
  const notices: string[] = [];
  for (const [annex, headings] of unshiftedAnnexes) {
    const base = `No printed-annex offset is recorded for ${resolved.act.label}; allegato ${annex} was treated as attachment position ${annex}`;
    if (headings.size === 0) {
      notices.push(`${base}.`);
    } else {
      for (const printed of headings) {
        notices.push(`${base}; the returned attachment prints ALLEGATO ${printed}.`);
      }
    }
  }
  if (unprocessed.length) {
    notices.push(
      'Resubmit the unprocessed selectors with the same act and version to italylaw_get_provision.',
    );
  }
  return {
    act: resolved.act,
    date_selection,
    results,
    unprocessed,
    notices,
    source: SOURCE,
  };
}
