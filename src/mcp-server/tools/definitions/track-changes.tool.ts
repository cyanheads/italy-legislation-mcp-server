/** @fileoverview Follow changes in the consolidated text of Italian state acts. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  actRefSchema,
  isoDateSchema,
  sourceSchema,
  verifiedActIdentitySchema,
} from '../../../domain/contracts.js';
import { trackChanges } from '../../../services/normattiva/track-changes.js';

const ruling = z
  .strictObject({
    number: z.string().describe('Decision number without leading zeroes, such as 196.'),
    year: z.int().describe('Four-digit ruling year derived from the T- code, such as 2026.'),
    label: z
      .string()
      .describe(
        'Formatted Constitutional Court citation without decision type (sentenza or ordinanza), such as Corte costituzionale, n. 196/2026.',
      ),
  })
  .describe(
    'Parsed Constitutional Court ruling (sentenza or ordinanza), present only when resolution is constitutional_court.',
  );
const modifier = z
  .object({
    codice_redazionale: z
      .string()
      .describe(
        'Raw Gazzetta act, Constitutional Court ruling, or notice code reported by Normattiva.',
      ),
    resolution: z
      .enum([
        'resolved',
        'constitutional_court',
        'unresolved',
        'notice_code',
        'temporarily_unavailable',
      ])
      .describe(
        'Whether the code identifies a resolved act, a Constitutional Court ruling (sentenza or ordinanza), has no verified match, identifies a notice, or could not be checked this time.',
      ),
    act: verifiedActIdentitySchema
      .optional()
      .describe('Publication identity for a resolved modifying act.'),
    ruling: ruling
      .optional()
      .describe(
        'Parsed Constitutional Court ruling (sentenza or ordinanza), present only when resolution is constitutional_court.',
      ),
  })
  .describe('One modifying act, Constitutional Court ruling, or notice code.');
const change = z
  .object({
    act: verifiedActIdentitySchema,
    last_modified: isoDateSchema.describe(
      'Consolidated-text change date reported by Normattiva (without modified_by or all_changes, each act appears only at its latest change in each window read).',
    ),
    modifiers: z.array(modifier).describe('Modifier codes reported for this act and change date.'),
  })
  .describe('One act and its observed consolidated-text change date.');
export const trackChangesTool = tool('italylaw_track_changes', {
  title: 'Track changes to Italian acts',
  description:
    'List observed changes to consolidated Italian state acts within an inclusive Rome-date window, newest first. Omit both dates for today and the six preceding days. By default, unfiltered calls report each act only at its latest change in each window read; set all_changes: true or read single-day windows to retrieve earlier change dates. Each row gives one act and change date with reported modifiers, parsed Constitutional Court T- rulings, and Gazzetta notice codes. To find changes reported for one modifier, pass modified_by and start the window at its Gazzetta Ufficiale publication date; calls with modified_by or all_changes: true scan active change dates so later amendments do not hide earlier ones, and wide windows that hit change_window_too_expensive can be split into smaller ranges. Use italylaw_list_versions for the lifecycle of a particular act.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.strictObject({
    from: isoDateSchema
      .optional()
      .describe('First change date, inclusive. Supply together with to.'),
    to: isoDateSchema
      .optional()
      .describe('Last change date, inclusive. Supply together with from.'),
    modified_by: actRefSchema
      .optional()
      .describe(
        'Act reference for the modifying publication reported by Normattiva. Filtered windows scan each active change date from its Gazzetta Ufficiale publication date onward; split wide windows if change_window_too_expensive occurs.',
      ),
    all_changes: z
      .boolean()
      .default(false)
      .describe(
        'Return every change date of each act, not only its latest one in the window. Costs one upstream request per date with changes (plus one trailing check per calendar year whose earliest change is after its start), at least 2.5 seconds apart, and every page repeats the scan, so raise limit rather than paging. At most about 20 active dates fit the 50-second budget (shared with modifier lookups); beyond that the call fails with change_window_too_expensive and the window must be split.',
      ),
    limit: z
      .int()
      .positive()
      .default(25)
      .describe('Maximum number of act and change-date pairs per page.'),
    offset: z.int().nonnegative().default(0).describe('Zero-based starting offset.'),
  }),
  output: z.object({
    from: isoDateSchema.describe('Inclusive first day.'),
    to: isoDateSchema.describe('Inclusive last day.'),
    modified_by: verifiedActIdentitySchema
      .optional()
      .describe('Verified modifying publication used to filter this window, when requested.'),
    changes: z.array(change).describe('Observed act and change-date pairs on this page.'),
    total: z
      .int()
      .describe(
        'Number of matching act and change-date pairs before pagination (without modified_by or all_changes, counts only the latest change per act in each window read).',
      ),
    limit: z.int().describe('Requested page size.'),
    offset: z.int().describe('Starting offset.'),
    next_offset: z.int().optional().describe('Offset for the next page, if any.'),
    notices: z.array(z.string()).describe('Change and modifier availability.'),
    source: sourceSchema.describe('Source attribution and usage notice.'),
  }),
  errors: [
    {
      reason: 'ambiguous_modifier',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Several publications match the modifying act reference.',
      recovery: 'Retry with the codice_redazionale and data_gu of one candidate.',
      thrownBy: 'service',
    },
    {
      reason: 'modifier_type_mismatch',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The modifying act cited a different act type than the verified publication for that number and year.',
      recovery:
        'Verify the cited act type against the returned candidates and retry with the matching codice_redazionale and data_gu.',
      thrownBy: 'service',
    },
    {
      reason: 'modifier_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The modifying act reference could not be verified.',
      recovery:
        'Use italylaw_lookup_citation to verify the modifying publication and retry with its GU coordinates.',
      thrownBy: 'service',
    },
    {
      reason: 'modifier_resolution_too_expensive',
      code: JsonRpcErrorCode.Timeout,
      when: 'Resolving the modifying act used the call deadline.',
      recovery: 'Retry with exact GU coordinates for the modifying act.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Normattiva has asked the client to slow down.',
      recovery: 'Wait for the retry interval before repeating the same call.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva could not complete a request within its retry budget.',
      recovery: 'Wait briefly and repeat the same call.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'unexpected_upstream_response',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Normattiva returned invalid change or modifier data.',
      recovery: 'Retry the change window or use italylaw_list_versions for a known act.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva rejected a change or modifier request.',
      recovery: 'Try a shorter change window or use italylaw_list_versions for a known act.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_selection',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Dates or selectors conflict or form an impossible calendar date.',
      recovery: 'Check the dates and selectors and repeat the call.',
      thrownBy: 'service',
    },
    {
      reason: 'change_window_overflow',
      code: JsonRpcErrorCode.ValidationError,
      when: 'One day in the window, named in the error, reaches the change-feed capacity, and a single day cannot be read in parts.',
      recovery:
        'Rerun with windows that skip the named day, or use italylaw_list_versions for the lifecycle of a known act.',
      thrownBy: 'service',
    },
    {
      reason: 'change_window_too_expensive',
      code: JsonRpcErrorCode.Timeout,
      when: 'The entire date range could not be read within the call deadline.',
      recovery: 'Split the dates into smaller windows and repeat each call.',
      thrownBy: 'service',
    },
  ],
  handler: (input, ctx) => trackChanges(input, ctx.signal),
});
