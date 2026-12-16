/**
 * @fileoverview List dated lifecycle events for a verified Italian state act.
 * @module mcp-server/tools/definitions/list-versions
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { isoDateSchema } from '../../../domain/contracts.js';
import { getExport } from '../../../services/normattiva/export-service.js';
import {
  exportDates,
  exportInputFields,
  exportOutputFields,
  exportOwner,
} from '../export-schemas.js';

const publicationDateNotice =
  'Event dates (published_on and valid_from) are Gazzetta Ufficiale publication dates of the underlying instrument, not entry-into-force dates; article text can change later. Use italylaw_get_provision for article wording and validity dates (valid_from, valid_to).';
const emptySourcesNotice =
  'Normattiva names no source act for one or more lifecycle events on this page; the change may come from a court ruling or a Gazzetta Ufficiale notice.';

const version = z
  .strictObject({
    number: z
      .int()
      .nonnegative()
      .describe('Stable upstream version number or zero-based source sequence.'),
    valid_from: isoDateSchema.describe(
      'Gazzetta Ufficiale publication date of the instrument behind this lifecycle event (court rulings and notices included), not the entry-into-force date; article text can change later. Prefer published_on, which carries the same date.',
    ),
    published_on: isoDateSchema.describe(
      'Gazzetta Ufficiale publication date of the instrument behind this lifecycle event (court rulings and notices included); article text can change later. Use italylaw_get_provision for article wording and validity dates.',
    ),
    event_id: z.string().describe('Event ID from the Akoma Ntoso lifecycle.'),
    sources: z
      .array(
        z
          .strictObject({
            uri: z.string().describe('Raw source URI as supplied by Normattiva.'),
            type: z.string().optional().describe('Source instrument type where derivable.'),
            issuer: z.string().optional().describe('Source issuer where derivable.'),
            date: isoDateSchema.optional().describe('Source instrument date where derivable.'),
            number: z.string().optional().describe('Source instrument number where supplied.'),
            urn: z.string().optional().describe('URN:NIR derived from a verified type and issuer.'),
          })
          .describe('Source linked to one lifecycle event.'),
      )
      .describe('All source references linked to this event.'),
  })
  .describe('One dated act-level lifecycle event.');

const bill = z
  .strictObject({
    label: z.string().describe('Source label for the parliamentary bill.'),
    uri: z.string().optional().describe('Linked raw bill URI where supplied.'),
  })
  .describe('One parliamentary bill.');

/** Return the original publication event and subsequent lifecycle events with linked sources. */
export const listVersionsTool = tool('italylaw_list_versions', {
  title: 'List Italian act lifecycle events',
  description:
    'List act-level lifecycle events newest first, with linked source acts and parliamentary bills. Event dates (published_on and valid_from) and the inclusive from/to filters are Gazzetta Ufficiale publication dates of the underlying instrument (court rulings and notices included), not entry-into-force dates; article text can change later. Page with offset. For the wording and validity dates of an article, use italylaw_get_provision. Pending export tokens also work with italylaw_get_act.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.strictObject({
    ...exportInputFields,
    from: isoDateSchema
      .optional()
      .describe(
        'Start of the inclusive interval for instrument Gazzetta Ufficiale publication dates (court rulings and notices included); article text can change later.',
      ),
    to: isoDateSchema
      .optional()
      .describe(
        'End of the inclusive interval for instrument Gazzetta Ufficiale publication dates (court rulings and notices included); article text can change later.',
      ),
    limit: z.int().positive().default(25).describe('Maximum number of matching events to return.'),
    offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe('Zero-based starting position in the filtered event list.'),
  }),
  output: z.strictObject({
    ...exportOutputFields,
    status: z
      .enum(['ready', 'pending', 'busy', 'not_found', 'ambiguous'])
      .describe(
        'Ready for dated events, pending or busy for export continuation, or not_found or ambiguous for act resolution.',
      ),
    coverage_from: isoDateSchema
      .optional()
      .describe('Original publication date in the Gazzetta Ufficiale.'),
    versions: z
      .array(version)
      .optional()
      .describe('Matching lifecycle events, newest first with ties in source order.'),
    bills: z.array(bill).optional().describe('Parliamentary bills identified in the export.'),
    total: z
      .int()
      .nonnegative()
      .optional()
      .describe('Number of matching events before pagination.'),
    limit: z
      .int()
      .positive()
      .optional()
      .describe('Maximum number of events requested for this page.'),
    offset: z.int().nonnegative().optional().describe('Starting offset used for this page.'),
    next_offset: z.int().nonnegative().optional().describe('Offset to pass to read the next page.'),
    notices: z
      .array(z.string().describe('One notice describing date semantics or missing event sources.'))
      .optional()
      .describe(
        'Present on ready responses (including empty pages) with publication-date semantics and, when an event on the page has no linked source act, a source note. Omitted on non-ready responses.',
      ),
  }),
  errors: [
    {
      reason: 'invalid_selection',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Both selectors were supplied, neither was supplied, the act cannot identify a single export, or from follows to.',
      recovery:
        'Pass either job_token or act and put from on or before to. Use italylaw_lookup_citation to verify the act identifier.',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Normattiva asks the client to slow down.',
      recovery: 'Wait for the indicated retry interval before calling the same tool again.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva could not complete the operation within the call budget.',
      recovery: 'Wait briefly and retry the same tool with the same inputs.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva rejected the request without a recognized corrective action.',
      recovery:
        'Check italylaw_list_reference for supported inputs and retry with a verified identifier.',
      thrownBy: 'service',
    },
    {
      reason: 'unexpected_upstream_response',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Normattiva returned an invalid response shape.',
      recovery: 'Retry the same tool or open the official act link from italylaw_search_acts.',
      thrownBy: 'service',
    },
    {
      reason: 'expired_export_job',
      code: JsonRpcErrorCode.NotFound,
      when: 'The continuation expired or is unavailable to this caller.',
      recovery: 'Restart italylaw_get_act or italylaw_list_versions with the act identifier.',
      thrownBy: 'service',
    },
    {
      reason: 'export_failed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva could not prepare or confirm the export.',
      recovery:
        'Wait for the suggested delay, then restart italylaw_get_act or italylaw_list_versions with the act identifier. Use italylaw_get_provision to read specific articles.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'export_identity_mismatch',
      code: JsonRpcErrorCode.SerializationError,
      when: 'There is no unique current expression for the exact GU identity.',
      recovery:
        'Read articles directly with italylaw_get_provision (pass original: true if the act is not yet in force), or open the official Normattiva act link.',
      thrownBy: 'service',
    },
    {
      reason: 'unsafe_export',
      code: JsonRpcErrorCode.SerializationError,
      when: 'The download location, archive or XML is unsafe or unsupported.',
      recovery:
        'Read the required articles with italylaw_get_provision or open the official Normattiva act link.',
      thrownBy: 'service',
    },
  ],
  async handler(input, ctx) {
    const { from, to, limit, offset } = input;
    if (from && to && from > to)
      throw ctx.fail('invalid_selection', 'The from date must be on or before the to date.');
    const result = await getExport({ ...input, owner: exportOwner(ctx.auth) }, ctx.signal);
    if (result.status !== 'ready') return result;
    const { act, archive, source } = result;
    const { document } = archive;
    const matching = document.versions
      .filter(({ valid_from }) => (!from || valid_from >= from) && (!to || valid_from <= to))
      .toSorted((a, b) => b.valid_from.localeCompare(a.valid_from));
    const versions = matching
      .slice(offset, offset + limit)
      .map((entry) => ({ ...entry, published_on: entry.valid_from }));
    const total = matching.length;
    const next = offset + versions.length;
    const notices = [publicationDateNotice];
    if (versions.some((entry) => entry.sources.length === 0)) notices.push(emptySourcesNotice);
    return {
      status: 'ready' as const,
      act,
      source,
      ...exportDates(archive),
      coverage_from: act.data_gu,
      versions,
      bills: document.bills,
      total,
      limit,
      offset,
      ...(next < total && { next_offset: next }),
      notices,
    };
  },
});
