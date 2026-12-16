/** @fileoverview Read a precise Italian article, comma, or letter in an identified version. */

import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  provisionInput,
  provisionOutput,
} from '../../../services/normattiva/provision-contract.js';
import { getProvision } from '../../../services/normattiva/provision-service.js';

/** Read a provision as originally published or as in force on a specified date. */
export const getProvisionTool = tool('italylaw_get_provision', {
  title: 'Read Italian legislative provisions',
  description:
    'Read Italian articles, commi and lettere. Provide a citation with an article or provide act and provisions separately. Select original text with original or text in force on a Rome calendar date with as_of. If no version is selected, read text in force today in Rome. Repeat a comma outline with the listed labels and follow its guidance when partial is true. Resubmit unprocessed selectors with the same act and version.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: provisionInput,
  output: provisionOutput,
  errors: [
    {
      reason: 'invalid_selection',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Selectors conflict, are missing, or contain unsupported address syntax.',
      recovery: 'Check the selector and date syntax in italylaw_list_reference, then retry.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Normattiva has reached its rate limit.',
      recovery: 'Wait for the indicated interval before repeating the call.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva did not respond within the retry budget.',
      recovery: 'Wait briefly and repeat the call with the same inputs.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva rejected the provision or publication request.',
      recovery: 'Use italylaw_list_reference to check supported identifiers and retry.',
      thrownBy: 'service',
    },
    {
      reason: 'unexpected_upstream_response',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Normattiva returned HTML exceeding parser limits, conflicting article or higher Arabic annex numbering, an unrecognized zero-start placeholder, or inconsistent publication data (unrecognized no-article HTML returns item-level unsupported_address).',
      recovery: 'Retry the call or open the official act link from italylaw_search_acts.',
      thrownBy: 'service',
    },
  ],
  handler: (input, ctx) => getProvision(input, ctx.signal),
});
