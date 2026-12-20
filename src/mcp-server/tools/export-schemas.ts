/**
 * @fileoverview Wire shapes shared by the two current-export tools.
 * @module mcp-server/tools/export-schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { AuthContext } from '@cyanheads/mcp-ts-core/utils';
import {
  actRefSchema,
  citationMissReasonSchema,
  isoDateSchema,
  sourceSchema,
  verifiedActIdentitySchema,
} from '../../domain/contracts.js';
import type { ExportArchive } from '../../services/normattiva/export-archive.js';

/** Derive a continuation owner only from validated authentication claims. */
export function exportOwner(auth: AuthContext | undefined): string | undefined {
  if (!auth) return undefined;
  return auth.tenantId
    ? JSON.stringify(['tenant', auth.tenantId])
    : JSON.stringify(['principal', auth.clientId, auth.sub]);
}

/** Common flat selectors for start and continuation calls. */
export const exportInputFields = {
  act: actRefSchema
    .optional()
    .describe(
      'Italian citation, URN:NIR, ELI, Normattiva or Gazzetta Ufficiale URL, or exact Gazzetta Ufficiale coordinates. Mutually exclusive with job_token.',
    ),
  job_token: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Resume a job from italylaw_get_act or italylaw_list_versions. Mutually exclusive with act. Tokens expire and are lost on server restart. Keep anonymous continuation tokens private.',
    ),
  wait_seconds: z
    .int()
    .min(0)
    .max(45)
    .default(30)
    .describe(
      'Stop polling this many seconds from the start of the call. Zero submits and confirms without polling. Setup and download can outlast this budget.',
    ),
};

/** Fields for continuation, identity outcomes, and ready output common to both tools. */
export const exportOutputFields = {
  act: verifiedActIdentitySchema
    .optional()
    .describe('Act identity verified against the Gazzetta Ufficiale publication.'),
  candidates: z
    .array(verifiedActIdentitySchema.describe('One exact publication identity.'))
    .optional()
    .describe(
      'Distinct publication identities when the act reference is ambiguous or cites a different act type.',
    ),
  found: z.literal(false).optional().describe('The act could not be found.'),
  reason: citationMissReasonSchema
    .optional()
    .describe('Lookup miss reason when status is not_found.'),
  job_token: z
    .string()
    .optional()
    .describe('Opaque continuation token to resume in either current-export tool.'),
  percent: z
    .number()
    .optional()
    .describe('Actual export progress percentage when supplied by Normattiva.'),
  retry_after_seconds: z
    .int()
    .nonnegative()
    .optional()
    .describe('Suggested delay before resuming or retrying.'),
  guidance: z
    .string()
    .optional()
    .describe('How to continue, disambiguate, or choose a different selector.'),
  expression_date: isoDateSchema
    .optional()
    .describe(
      'Date from which the exported text applies, as recorded in Akoma Ntoso. A date after extracted_on is the entry into force of an act published but not yet in force.',
    ),
  extracted_on: isoDateSchema.optional().describe('Current export extraction day in Rome.'),
  scheduled: z
    .literal(true)
    .optional()
    .describe(
      'Present when expression_date is after extracted_on: the act is not yet in force, and the text takes effect on expression_date.',
    ),
  source: sourceSchema.describe('Normattiva attribution and usage notice.'),
};

/** Dating fields of a ready export; `scheduled` appears only for text that takes effect later. */
export function exportDates({ document, extracted_on }: ExportArchive) {
  return {
    extracted_on,
    expression_date: document.expression_date,
    ...(document.expression_date > extracted_on && { scheduled: true as const }),
  };
}
