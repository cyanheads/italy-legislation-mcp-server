---
name: italy-legislation-guide
description: Use with italylaw_* to disambiguate Italian state acts, locate a code article or annex, verify wording in force on a date, or trace a consolidated-text change to the underlying provision and amendment.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.5"
---

## Scope

Use the keyless Normattiva corpus for Italian state legislation. Use other sources for regional law, case law, EU legislation itself, or bulk downloads.

## Identifiers

- An exact Gazzetta Ufficiale (GU) publication is the pair `codice_redazionale` and `data_gu` (publication code and date). Take the pair from a search result, resolved citation, ambiguity candidate, or change-feed act. An annual act number or GU issue number alone can point to multiple publications.
- `italylaw_lookup_citation` also returns the provision address and date selection when present in the citation. Keep them with the resolved publication. For example, `art. 2043 c.c.` resolves to article 2043 in annex 2 of R.D. 262/1942. `italylaw_get_provision` counts annexes in the order Normattiva publishes the attachments, which can run past the printed number when an index or another unnumbered attachment comes first: the code printed as Allegato 1 of D.Lgs. 104/2010 is annex 2. If a printed number misses or returns the index, try the next one. `italylaw_get_act` paths keep the printed labels. Use `italylaw_list_reference` for code aliases, identifier forms, or valid act types.
- For a large code, start `italylaw_get_act` with `depth: 1`. To expand a node with `children_omitted`, copy its exact `path` into `part` and use `outline: true, depth: 2`. For its full text, pass the path alone with the act. Identical printed labels can occur in different parts of an act, so use the outline or returned candidate paths.

## Gates

- Resolve ambiguous citations and type mismatches before quoting. Check each candidate against the cited instrument, then select its exact GU pair. If Italian keyword search yields no match, try different Italian terms or wider filters. Additional filters beyond type and year can disable exact phrase matching. Check the returned title or `eu_references` for the exact EU instrument and inspect the Italian measure before concluding it implements that instrument.
- For wording on a specific day, read the provision using that calendar date. For original wording, select the original version separately. An article published in *vacatio legis* (before its future entry-into-force date) returns `not_found` with `reason: "not_yet_in_force"`, `valid_from`, and `scheduled: true`; repeat with `as_of` on or after `valid_from` or `original: true`. An act without a `urn`, or a regio decreto-legge, is read only in its current form, so its text cannot be read until `valid_from` arrives: then repeat the call without `as_of` (until that day, a read dated on or after `valid_from` returns `unsupported_address`). For those acts a dated read answers only when the current form was already in force; take other past wording and the original from the official link. `italylaw_get_act` and `italylaw_list_versions` return an unamended act's published text and original publication event with `scheduled: true` and `expression_date` set to the entry-into-force date. Search's `in_force_on` includes acts that had already been repealed by the selected date. Establish the wording and its applicability from provision-level evidence. GU publication, enactment, export expression, lifecycle event, and feed dates describe different things.
- A partial provision outline can omit later commi. When today's article is incomplete, use `italylaw_get_act` and follow its exact article path. For an original or historical read the service cannot verify, follow the returned official Normattiva link for the requested version when available. Leave the wording unverified if you cannot obtain that version. Keep the annex, suffix and version when retrying. If the article has no printed comma labels, omit the comma and letter to read the whole article and locate the passage in its text.

## Core chain

Resolve the citation with `italylaw_lookup_citation`, or identify the act with `italylaw_search_acts` for a topic search. Carry the GU pair and the applicable article, annex and date into `italylaw_get_provision`. To select a narrower passage, use the provision outline's printed comma labels, including leading zeros and suffixes.

## Workflows

- **Trace an amendment.** `italylaw_track_changes` finds reported consolidated-text changes in a window. To find acts a decree amended, set `modified_by` to the decree and start at its GU publication date; filtered calls scan active change dates from that date onward so later amendments do not hide earlier ones, and wide windows that hit `change_window_too_expensive` should be split into smaller date ranges. A day too busy for the feed fails as `change_window_overflow` naming the day; rerun the windows the recovery names, which skip that day. Use `italylaw_list_versions` on an affected act for lifecycle events and their source references. Treat unresolved modifier or notice codes as leads. Read the same provision at the relevant dates to see what changed.
- **Continue interrupted work.** Resubmit only `unprocessed` citations or provision selectors, retaining the act and date for provisions. For a pending or busy export that returns a `job_token`, wait as indicated and resume `italylaw_get_act` or `italylaw_list_versions` with that token, retaining the desired part or date window. If busy without a token, retry with the act when indicated. If the token expires, restart with the act. If Normattiva reports `export_failed`, wait for the suggested delay and start a new job by act identifier. Use `italylaw_get_provision` for individual articles while exports are unavailable.
