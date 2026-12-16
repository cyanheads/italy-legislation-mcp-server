/** @fileoverview Provision read input, article results, and act-resolution outcomes. */

import { z } from 'zod';
import {
  absoluteUrlSchema,
  actRefSchema,
  citationMissReasonSchema,
  dateSelectionSchema,
  isoDateSchema,
  provisionAddressSchema,
  sourceSchema,
  verifiedActIdentitySchema,
} from '../../domain/contracts.js';

const rawAddress = z
  .strictObject({
    article: z
      .string()
      .describe(
        'Numeric article label, including positive decimals such as 518.1. Preserve any leading zeroes. Use 1 for an annex without articles.',
      ),
    suffix: z
      .string()
      .optional()
      .describe(
        'Italian article suffix from bis through tricies, optionally with a positive decimal such as bis.1.',
      ),
    annex: z
      .int()
      .positive()
      .optional()
      .describe(
        'Annex containing the article, counted in the order Normattiva publishes the attachments. An unnumbered attachment such as an index makes it higher than the printed number.',
      ),
    comma: z
      .string()
      .optional()
      .describe('Comma label or inclusive range, such as 1-bis or 1-bis..3.'),
    letter: z.string().optional().describe('Letter within a single specified comma.'),
  })
  .describe('Article address with separate fields for each selector.');
const selector = z
  .union([
    z
      .string()
      .min(1)
      .describe('Italian provision selector such as art. 3-bis, comma 1, lettera a.'),
    rawAddress,
  ])
  .describe('One article address given as text or as separate fields.');

/** Select precise articles and the text of a single legal version. */
export const provisionInput = z.strictObject({
  act: actRefSchema.describe(
    'Publication coordinates or an Italian citation, URN:NIR, ELI, Normattiva or Gazzetta Ufficiale URL.',
  ),
  provisions: z
    .array(selector)
    .min(1)
    .optional()
    .describe(
      'Ordered article selectors. Up to 10 are processed per call. Omit when act includes a provision.',
    ),
  as_of: isoDateSchema
    .optional()
    .describe(
      'Read the text in force on this Rome calendar date. Mutually exclusive with original.',
    ),
  original: z
    .literal(true)
    .optional()
    .describe('Read the text as originally published. Mutually exclusive with as_of.'),
  outline: z
    .boolean()
    .optional()
    .describe('Return addressable comma labels and lengths. Omit any letter selector.'),
});

export type ProvisionInput = z.output<typeof provisionInput>;

const address = {
  address: provisionAddressSchema.describe('Normalized requested provision address.'),
};
const guidance = { guidance: z.string().describe('How to continue or recover from this result.') };
const article = {
  label: z.string().describe('Printed article label.'),
  heading: z.string().optional().describe('Printed article heading when present.'),
};
const candidates = {
  candidates: z
    .array(verifiedActIdentitySchema)
    .describe('Matching acts to disambiguate by their publication coordinates.'),
};
const officialLink = absoluteUrlSchema
  .optional()
  .describe('Official Normattiva URL for the requested provision and version when available.');

const provisionResult = z
  .discriminatedUnion('status', [
    z
      .strictObject({
        ...address,
        ...article,
        status: z.literal('found').describe('The requested text was found.'),
        text_markdown: z.string().describe('Complete selected Italian legal text in Markdown.'),
        valid_from: isoDateSchema
          .optional()
          .describe('First day of verified validity, when available.'),
        valid_to: isoDateSchema
          .nullable()
          .optional()
          .describe(
            'Last day of verified validity when available, or null for open-ended validity.',
          ),
        scheduled: z
          .boolean()
          .optional()
          .describe('Whether verified validity starts after today in Rome.'),
        normattiva_url: officialLink,
        text_source: z
          .enum(['article', 'current_export'])
          .describe(
            'Whether the text comes from the article record or the current consolidated act export.',
          ),
      })
      .describe('Text found at the requested provision address and version.'),
    z
      .strictObject({
        ...address,
        ...guidance,
        status: z
          .literal('not_found')
          .describe('The requested date or provision could not be matched.'),
        reason: z
          .enum([
            'article_absent',
            'selector_absent',
            'date_before_publication',
            'not_yet_in_force',
          ])
          .describe(
            'Whether the article is absent, the narrower selector is absent, the date precedes publication, or the article is not yet in force.',
          ),
        valid_from: isoDateSchema
          .optional()
          .describe('First day of scheduled validity when reason is not_yet_in_force.'),
        scheduled: z
          .boolean()
          .optional()
          .describe('Whether scheduled validity starts after today in Rome.'),
      })
      .describe('The requested provision or version was not found.'),
    z
      .strictObject({
        ...address,
        ...candidates,
        ...guidance,
        status: z
          .literal('ambiguous')
          .describe('The provision lookup matched multiple publications.'),
      })
      .describe('A provision lookup with competing publication identities.'),
    z
      .strictObject({
        ...address,
        ...article,
        ...guidance,
        status: z
          .literal('outline')
          .describe('The result lists addressable commi instead of legal text.'),
        partial: z
          .literal(true)
          .optional()
          .describe('The outline covers the available fragment and the article may continue.'),
        normattiva_url: officialLink,
        commi: z
          .array(
            z
              .strictObject({
                label: z.string().describe('Exact comma label for a follow-up request.'),
                heading: z.string().optional().describe('Printed comma heading when present.'),
                characters: z
                  .int()
                  .nonnegative()
                  .describe(
                    'Number of Unicode code points in the rendered Markdown for the comma.',
                  ),
              })
              .describe('One addressable comma in the article.'),
          )
          .describe('Addressable commi in source order.'),
      })
      .describe('An outline of the selected provision.'),
    z
      .strictObject({
        ...address,
        ...guidance,
        status: z
          .literal('upstream_refused')
          .describe('Normattiva did not serve the requested version.'),
        normattiva_url: officialLink,
        retry_after_seconds: z
          .number()
          .nonnegative()
          .optional()
          .describe('Suggested wait before repeating the request, if available.'),
      })
      .describe('A provision temporarily unavailable from Normattiva.'),
    z
      .strictObject({
        ...address,
        ...guidance,
        status: z
          .literal('unsupported_address')
          .describe('The requested address could not be represented or verified.'),
        normattiva_url: officialLink,
      })
      .describe('A provision address unavailable with the supported selectors.'),
  ])
  .describe('Outcome for one requested provision.');

export type ProvisionResult = z.output<typeof provisionResult>;

/** The top-level act resolution or ordered provision results. */
export const provisionOutput = z.strictObject({
  act: verifiedActIdentitySchema.optional().describe('Resolved publication.'),
  date_selection: dateSelectionSchema.optional().describe('Effective version request.'),
  results: z.array(provisionResult).optional().describe('Provision results in input order.'),
  unprocessed: z
    .array(selector)
    .optional()
    .describe('Exact selectors remaining for the next call.'),
  notices: z
    .array(z.string())
    .optional()
    .describe('Continuation instructions and unshifted printed-annex position notices.'),
  found: z.literal(false).optional().describe('The requested act could not be uniquely resolved.'),
  reason: citationMissReasonSchema
    .optional()
    .describe('Lookup miss reason when the act could not be found.'),
  candidates: candidates.candidates
    .optional()
    .describe('Distinct matching publications, where applicable.'),
  guidance: guidance.guidance
    .optional()
    .describe('How to recover from an act-level miss or ambiguity.'),
  source: sourceSchema.describe('Normattiva Open Data attribution and legal notice.'),
});

export type ProvisionOutput = z.output<typeof provisionOutput>;
