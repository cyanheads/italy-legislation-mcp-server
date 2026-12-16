/** @fileoverview Assemble date-ordered change pages from the Normattiva change feed. */
import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  serializationError,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import {
  type ActRef,
  romeToday,
  SOURCE,
  type VerifiedActIdentity,
} from '../../domain/contracts.js';
import { actCoordinatesKey } from '../../domain/reference.js';
import { observeChange } from './current-export-cache.js';
import { resolveAct } from './discovery-service.js';
import { getNormattivaClient } from './normattiva-client.js';
import { actFromRow, searchActs } from './search-acts.js';

const DAY_MS = 86_400_000;
const offsetFormat = new Intl.DateTimeFormat('en', {
  timeZone: 'Europe/Rome',
  timeZoneName: 'shortOffset',
});
function dayAfter(day: string, delta: number) {
  return new Date(Date.parse(day) + delta * DAY_MS).toISOString().slice(0, 10);
}
function midnight(day: string) {
  const stamp = Date.parse(day);
  const offset = offsetFormat
    .formatToParts(new Date(stamp))
    .find((part) => part.type === 'timeZoneName')
    ?.value.match(/GMT([+-])(\d+)(?::(\d+))?/);
  const minutes = offset
    ? (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * (offset[1] === '-' ? -1 : 1)
    : 0;
  return stamp - minutes * 60_000;
}
/**
 * Recovery for a day the feed cannot list: the windows inside the caller's that skip it. `start` is the
 * first day read (`from`, or a later modifier GU date), so no offered window is empty.
 */
function overflowHint(day: string, from: string, start: string, to: string) {
  const windows = [
    ...(day > start ? [`from ${from} and to ${dayAfter(day, -1)}`] : []),
    ...(day < to ? [`from ${dayAfter(day, 1)} and to ${to}`] : []),
  ];
  const lifecycle = 'Use italylaw_list_versions for the lifecycle of a known act.';
  return windows.length
    ? `Skip ${day}: rerun italylaw_track_changes with ${windows.join(', then with ')}. ${lifecycle}`
    : lifecycle;
}
type ConstitutionalCourtRuling = {
  number: string;
  year: number;
  label: string;
};
const constitutionalCourtCode = /^T-(\d{2})(\d{4})$/i;
function parseConstitutionalCourtRuling(
  code: string,
  rowYear: number,
): ConstitutionalCourtRuling | undefined {
  const match = constitutionalCourtCode.exec(code);
  if (!match) return undefined;
  const year = 2000 + Number(match[1]);
  const decisionNumber = Number(match[2]);
  if (decisionNumber === 0 || year > rowYear) return undefined;
  const number = String(decisionNumber);
  return { number, year, label: `Corte costituzionale, n. ${number}/${year}` };
}
type Modifier = {
  codice_redazionale: string;
  resolution:
    | 'notice_code'
    | 'constitutional_court'
    | 'unresolved'
    | 'temporarily_unavailable'
    | 'resolved';
  act?: VerifiedActIdentity;
  ruling?: ConstitutionalCourtRuling;
};
const modifiers = new Map<string, { expires: number; result: Modifier }>();
async function modifier(code: string, rowYear: number, signal: AbortSignal): Promise<Modifier> {
  if (!/^\d{2}G[0-9]+$/i.test(code)) {
    if (/^\d{2}A/i.test(code)) return { codice_redazionale: code, resolution: 'notice_code' };
    const ruling = parseConstitutionalCourtRuling(code, rowYear);
    return ruling
      ? { codice_redazionale: code, resolution: 'constitutional_court', ruling }
      : { codice_redazionale: code, resolution: 'unresolved' };
  }
  const exactCode = code.toUpperCase();
  const cached = modifiers.get(exactCode);
  if (cached && cached.expires > Date.now()) return { ...cached.result, codice_redazionale: code };
  let offset: number | undefined = 0,
    act: VerifiedActIdentity | undefined;
  while (offset !== undefined && !act) {
    signal.throwIfAborted();
    const page = await searchActs(
      { title_words: exactCode, sort: 'newest', offset, limit: 500 },
      signal,
    );
    act = page.acts.find((candidate) => candidate.codice_redazionale === exactCode);
    offset = page.next_offset;
  }
  const result: Modifier = act
    ? { codice_redazionale: exactCode, resolution: 'resolved', act }
    : { codice_redazionale: exactCode, resolution: 'unresolved' };
  if (modifiers.size >= 2048) {
    const oldest = modifiers.keys().next();
    if (!oldest.done) modifiers.delete(oldest.value);
  }
  modifiers.set(exactCode, { result, expires: Date.now() + (act ? DAY_MS : 300_000) });
  return { ...result, codice_redazionale: code };
}

/** Candidate publications for a modifier error, listed for the message with `; ` since labels contain commas. */
function modifierCandidates(acts: VerifiedActIdentity[]) {
  const candidates = acts.map(({ codice_redazionale, data_gu, label }) => ({
    codice_redazionale,
    data_gu,
    label,
  }));
  const listed = candidates
    .map(({ codice_redazionale, data_gu, label }) => `${label} (${codice_redazionale}, ${data_gu})`)
    .join('; ');
  return { candidates, listed };
}

async function resolveModifier(
  ref: ActRef,
  caller: AbortSignal,
  deadline: AbortSignal,
  signal: AbortSignal,
) {
  const resolved = await resolveAct(ref, signal).catch((error: unknown) => {
    caller.throwIfAborted();
    if (deadline.aborted)
      throw timeout('The modifying act could not be resolved within the call deadline.', {
        reason: 'modifier_resolution_too_expensive',
      });
    throw error;
  });
  if (resolved.status === 'ambiguous') {
    const { candidates, listed } = modifierCandidates(resolved.candidates);
    throw validationError(`Several publications match the modifying act. Candidates: ${listed}.`, {
      reason: 'ambiguous_modifier',
      candidates,
    });
  }
  if (resolved.status === 'not_found') {
    if (resolved.reason === 'cited_type_mismatch' && resolved.candidates?.length) {
      const { candidates, listed } = modifierCandidates(resolved.candidates);
      throw validationError(
        `The modifying act type does not match the verified number and year. Candidates: ${listed}.`,
        {
          reason: 'modifier_type_mismatch',
          candidates,
        },
      );
    }
    throw notFound(`The modifying act could not be verified (${resolved.reason}).`, {
      reason: 'modifier_not_found',
      lookup_reason: resolved.reason,
      recovery: { hint: resolved.guidance },
    });
  }
  return resolved.act;
}

/** The upstream has no change-date order or native paging. Read all windows before slicing. */
export async function trackChanges(
  input: {
    from?: string | undefined;
    to?: string | undefined;
    modified_by?: ActRef | undefined;
    all_changes?: boolean | undefined;
    limit: number;
    offset: number;
  },
  caller: AbortSignal,
) {
  const { limit, offset } = input;
  const today = romeToday(),
    from = input.from ?? dayAfter(today, -6),
    to = input.to ?? today;
  if (Boolean(input.from) !== Boolean(input.to) || from > to)
    throw validationError('Supply both dates in chronological order.', {
      reason: 'invalid_selection',
    });
  const deadline = AbortSignal.timeout(50_000),
    signal = AbortSignal.any([caller, deadline]);
  const modifyingAct = input.modified_by
    ? await resolveModifier(input.modified_by, caller, deadline, signal)
    : undefined;
  const scanAll = Boolean(modifyingAct || input.all_changes);
  const effectiveFrom = modifyingAct && from < modifyingAct.data_gu ? modifyingAct.data_gu : from;
  const entries = new Map<
    string,
    { act: VerifiedActIdentity; last_modified: string; codes: Set<string> }
  >();
  async function read(start: string, end: string): Promise<void> {
    let cursorEnd = end;
    while (true) {
      signal.throwIfAborted();
      const range = {
        dataInizioAggiornamento: new Date(midnight(start)).toISOString(),
        dataFineAggiornamento: new Date(midnight(dayAfter(cursorEnd, 1)) - 1).toISOString(),
      };
      const data = await getNormattivaClient().changes(range, signal);
      if ('overflow' in data || data.numeroAttiTrovati >= 7000 || data.listaAtti.length >= 7000) {
        if (start === cursorEnd)
          throw validationError(
            `The Normattiva change feed reached its 7,000-act limit on ${start}, and a single day cannot be read in parts.`,
            {
              reason: 'change_window_overflow',
              day: start,
              recovery: { hint: overflowHint(start, from, effectiveFrom, to) },
            },
          );
        const middle = dayAfter(
          start,
          Math.floor((Date.parse(cursorEnd) - Date.parse(start)) / DAY_MS / 2),
        );
        await read(start, middle);
        await read(dayAfter(middle, 1), cursorEnd);
        return;
      }
      if (data.listaAtti.length !== data.numeroAttiTrovati) {
        throw serializationError('Normattiva returned an incomplete change-feed window.', {
          reason: 'unexpected_upstream_response',
        });
      }
      let maxDate: string | undefined;
      for (const row of data.listaAtti) {
        const act = actFromRow(row),
          last_modified = row.dataUltimaModifica;
        if (!last_modified)
          throw serializationError('A changed act lacked its modification date.', {
            reason: 'unexpected_upstream_response',
          });
        if (!maxDate || last_modified > maxDate) maxDate = last_modified;
        const key = `${actCoordinatesKey(act)}/${last_modified}`;
        const entry = entries.get(key) ?? { act, last_modified, codes: new Set<string>() };
        for (const code of row.ultimiAttiModificanti?.split(/\s+/) ?? [])
          if (code) entry.codes.add(code);
        entries.set(key, entry);
        observeChange(act, last_modified);
      }
      if (!scanAll || !maxDate) return;
      const bounded = maxDate < cursorEnd ? maxDate : cursorEnd;
      if (bounded <= start) return;
      cursorEnd = dayAfter(bounded, -1);
    }
  }
  try {
    for (let start = effectiveFrom; start <= to; ) {
      const year = start.slice(0, 4);
      const end = to.startsWith(year) ? to : `${year}-12-31`;
      await read(start, end);
      if (end === to) break;
      start = dayAfter(end, 1);
    }
  } catch (error) {
    caller.throwIfAborted();
    if (deadline.aborted)
      throw timeout('The change window exceeded the available time.', {
        reason: 'change_window_too_expensive',
      });
    throw error;
  }
  const matches = [...entries.values()];
  const matchesModifier = (code: string) => code.toUpperCase() === modifyingAct?.codice_redazionale;
  const ordered = (
    modifyingAct ? matches.filter((entry) => [...entry.codes].some(matchesModifier)) : matches
  ).sort(
    (a, b) =>
      b.last_modified.localeCompare(a.last_modified) ||
      b.act.data_gu.localeCompare(a.act.data_gu) ||
      a.act.codice_redazionale.localeCompare(b.act.codice_redazionale),
  );
  const changes = [];
  const notices: string[] = [];
  for (const entry of ordered.slice(offset, offset + limit)) {
    const rowYear = Number(entry.last_modified.slice(0, 4));
    const resolved: Modifier[] = [];
    for (const code of entry.codes) {
      caller.throwIfAborted();
      if (modifyingAct && matchesModifier(code)) {
        resolved.push({ codice_redazionale: code, resolution: 'resolved', act: modifyingAct });
        continue;
      }
      try {
        resolved.push(await modifier(code, rowYear, signal));
      } catch (error) {
        caller.throwIfAborted();
        if (
          !deadline.aborted &&
          (!(error instanceof McpError) ||
            ![
              JsonRpcErrorCode.Timeout,
              JsonRpcErrorCode.ServiceUnavailable,
              JsonRpcErrorCode.RateLimited,
            ].includes(error.code) ||
            error.data?.reason === 'upstream_rejected')
        )
          throw error;
        resolved.push({ codice_redazionale: code, resolution: 'temporarily_unavailable' });
      }
    }
    changes.push({ act: entry.act, last_modified: entry.last_modified, modifiers: resolved });
  }
  if (!ordered.length) {
    if (!modifyingAct) {
      notices.push(
        'No consolidated-text changes were reported in this window. Change the dates and rerun italylaw_track_changes.',
      );
    } else if (to < modifyingAct.data_gu) {
      notices.push(
        `No consolidated-text changes were reported for ${modifyingAct.codice_redazionale} because this window ends before its Gazzetta Ufficiale publication date (${modifyingAct.data_gu}). Start the window on or after ${modifyingAct.data_gu}.`,
      );
    } else if (from > modifyingAct.data_gu) {
      notices.push(
        `No consolidated-text changes were reported for ${modifyingAct.codice_redazionale} in this window. Start the window at its Gazzetta Ufficiale publication date (${modifyingAct.data_gu}).`,
      );
    } else {
      notices.push(
        `No consolidated-text changes were reported for ${modifyingAct.codice_redazionale} in this window. Extend the to date to search later consolidations, or check italylaw_list_versions on an affected act.`,
      );
    }
  } else if (!scanAll && from < to) {
    notices.push(
      'Each act appears only at its latest change in each window read, so earlier changes may be omitted. Pass all_changes: true or query single-day windows to show the rest.',
    );
  }
  if (changes.some((c) => c.modifiers.some((m) => m.resolution === 'temporarily_unavailable')))
    notices.push('Some modifier lookups were unavailable. The reported codes are preserved.');
  return {
    from,
    to,
    ...(modifyingAct && { modified_by: modifyingAct }),
    changes,
    total: ordered.length,
    limit,
    offset,
    ...(offset + changes.length < ordered.length ? { next_offset: offset + changes.length } : {}),
    notices,
    source: SOURCE,
  };
}
