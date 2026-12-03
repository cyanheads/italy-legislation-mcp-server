/** @fileoverview Search Italian state legislation by words and publication metadata. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { sourceSchema, verifiedActIdentitySchema } from '../../../domain/contracts.js';
import {
  searchActs,
  searchFilters,
  searchInput,
} from '../../../services/normattiva/search-acts.js';

const facetList = z.array(
  z
    .object({
      code: z.string().describe('Normattiva category code.'),
      label: z
        .string()
        .optional()
        .describe('Display label when supplied or known for this act type.'),
      count: z.int().nonnegative().optional().describe('Matching act count when supplied.'),
    })
    .describe('One category in the search breakdown.'),
);
export const searchActsTool = tool('italylaw_search_acts', {
  title: 'Search Italian state acts',
  description:
    'Search Italian state acts by Italian words in titles or article text, act type, enactment or publication dates, and number. Results follow publication order. Use the returned GU coordinates with italylaw_get_act or italylaw_get_provision.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: searchInput,
  output: z.object({
    acts: z
      .array(verifiedActIdentitySchema)
      .describe('Matched acts with exact publication identifiers.'),
    facets: z
      .object({
        type: facetList.optional().describe('Matching categories by act type, when requested.'),
        year: facetList
          .optional()
          .describe('Matching categories by enactment year, when requested.'),
        issuer: facetList.optional().describe('Matching categories by issuer, when requested.'),
      })
      .optional()
      .describe('Requested search breakdowns as supplied by Normattiva.'),
    total: z.int().describe('Total upstream matches.'),
    offset: z.int().describe('Starting result offset.'),
    limit: z.int().describe('Effective page size.'),
    sort: z.enum(['newest', 'oldest']).describe('Publication sort order.'),
    filters: searchFilters.describe('Normalized search filters.'),
    next_offset: z.int().optional().describe('Pass this offset to read the next page.'),
    notices: z
      .array(z.string())
      .describe(
        'Ignored blank filters, matching behavior, date semantics, limit adjustments, or zero-result guidance.',
      ),
    source: sourceSchema.describe('Normattiva attribution and usage notice.'),
  }),
  errors: [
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
      when: 'Normattiva returned invalid search data or an incomplete page.',
      recovery:
        'Retry the search. If the act citation is already known, use italylaw_lookup_citation.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva rejected the search request.',
      recovery: 'Check the filters against italylaw_list_reference and retry the search.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_act_type',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The type is outside the official act vocabulary.',
      recovery: 'Call italylaw_list_reference with topic act_types and use a listed type.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_selection',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Dates or selectors conflict or form an impossible calendar date.',
      recovery: 'Check the dates and selectors and repeat the call.',
      thrownBy: 'service',
    },
  ],
  handler: (input, ctx) => searchActs(input, ctx.signal),
});
