/**
 * @fileoverview Tenant-bound continuation for the current Normattiva AKN export.
 * @module services/normattiva/export-service
 */

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  McpError,
  notFound,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { parseCitation } from '../../domain/citations.js';
import {
  type ActCoordinates,
  type ActRef,
  type CitationMissReason,
  type ISODate,
  romeToday,
  SOURCE,
  type VerifiedActIdentity,
} from '../../domain/contracts.js';
import { actCoordinatesKey, isCodeAnnex, resolvePrintedAnnex } from '../../domain/reference.js';
import { cacheCurrentExport, getValidatedExport } from './current-export-cache.js';
import { resolveAct } from './discovery-service.js';
import { reclaimableExportJob } from './export-admission.js';
import { type ExportArchive, readExportArchive } from './export-archive.js';
import { exportFilters } from './export-filters.js';
import { getNormattivaClient } from './normattiva-client.js';
import type { NormattivaExportStatus } from './normattiva-dto.js';

const jobTtlMs = 86_400_000;
const maxJobs = 128;
const deadlineMs = 50_000;
const pollSeconds = 3;

interface ExportInput {
  act?: ActRef | undefined;
  job_token?: string | undefined;
  owner?: string | undefined;
  part?: string | undefined;
  wait_seconds: number;
}

type ProviderState =
  | { phase: 'submit' }
  | { phase: 'confirm' | 'confirm_unknown' | 'poll' | 'download'; providerToken: string }
  | { phase: 'ready'; extractedOn: ISODate; expressionDate: ISODate }
  | { phase: 'failed' };

interface Job {
  act: VerifiedActIdentity;
  active: boolean;
  annex?: number;
  createdAt: number;
  key?: string;
  nextPollAt: number;
  owner?: string;
  percent?: number;
  state: ProviderState;
  token: string;
  validating: number;
}

type ExportResult =
  | {
      status: 'ready';
      act: VerifiedActIdentity;
      annex?: number;
      archive: ExportArchive;
      defaultPart?: string;
      source: typeof SOURCE;
    }
  | {
      status: 'pending';
      act: VerifiedActIdentity;
      job_token: string;
      percent?: number;
      retry_after_seconds: number;
      guidance: string;
      source: typeof SOURCE;
    }
  | {
      status: 'busy';
      act: VerifiedActIdentity;
      job_token?: string;
      retry_after_seconds?: number;
      guidance: string;
      source: typeof SOURCE;
    }
  | {
      status: 'not_found';
      found: false;
      reason: CitationMissReason;
      candidates?: VerifiedActIdentity[];
      guidance: string;
      source: typeof SOURCE;
    }
  | {
      status: 'ambiguous';
      candidates: VerifiedActIdentity[];
      guidance: string;
      source: typeof SOURCE;
    };

const jobs = new Map<string, Job>();
const byAct = new Map<string, Job>();

function keyFor(
  owner: string | undefined,
  act: ActCoordinates,
  annex?: number,
): string | undefined {
  if (owner === undefined) return undefined;
  return annex === undefined
    ? JSON.stringify([owner, actCoordinatesKey(act)])
    : JSON.stringify([owner, actCoordinatesKey(act), annex]);
}

function remove(job: Job): void {
  jobs.delete(job.token);
  if (job.key !== undefined && byAct.get(job.key) === job) byAct.delete(job.key);
}

function sweep(): void {
  const now = Date.now();
  for (const job of jobs.values()) {
    if (!job.active && job.validating === 0 && now - job.createdAt >= jobTtlMs) remove(job);
  }
}

function makeJob(
  act: VerifiedActIdentity,
  owner: string | undefined,
  annex?: number,
): Job | undefined {
  if (jobs.size >= maxJobs) {
    const reclaimable = reclaimableExportJob(jobs.values());
    if (!reclaimable) return undefined;
    remove(reclaimable);
  }
  const key = keyFor(owner, act, annex);
  const job: Job = {
    act,
    ...(annex !== undefined && { annex }),
    ...(key !== undefined && { key }),
    ...(owner !== undefined && { owner }),
    token: randomUUID(),
    createdAt: Date.now(),
    active: false,
    validating: 0,
    state: { phase: 'submit' },
    nextPollAt: 0,
  };
  jobs.set(job.token, job);
  if (key !== undefined) byAct.set(key, job);
  return job;
}

function expired() {
  return notFound('This continuation token is no longer available.', {
    reason: 'expired_export_job',
  });
}

function ready(
  act: VerifiedActIdentity,
  archive: ExportArchive,
  annex?: number,
  defaultPart?: string,
): ExportResult {
  return {
    status: 'ready',
    act,
    ...(annex !== undefined && { annex }),
    archive,
    ...(defaultPart !== undefined && { defaultPart }),
    source: SOURCE,
  };
}

function pending(job: Job, defaultPart?: string): ExportResult {
  return {
    status: 'pending',
    act: job.act,
    job_token: job.token,
    ...(job.percent !== undefined && { percent: job.percent }),
    retry_after_seconds: Math.max(1, Math.ceil((job.nextPollAt - Date.now()) / 1000)),
    guidance: defaultPart
      ? `Resume with this job_token in italylaw_get_act with part "${defaultPart}", or in italylaw_list_versions.`
      : 'Resume with this job_token in italylaw_get_act or italylaw_list_versions. Add the desired part or date filters when resuming.',
    source: SOURCE,
  };
}

function busy(act: VerifiedActIdentity, job?: Job, retryAfter?: number): ExportResult {
  const hasToken = job && 'providerToken' in job.state;
  return {
    status: 'busy',
    act,
    ...(hasToken && { job_token: job.token }),
    ...(retryAfter !== undefined && { retry_after_seconds: retryAfter }),
    guidance: hasToken
      ? 'Wait briefly and resume with this job_token.'
      : 'Wait briefly and retry with the same act identifier.',
    source: SOURCE,
  };
}

function noteStatus(
  job: Job,
  status: Extract<NormattivaExportStatus, { status: 'pending' }>,
): void {
  if (status.percent !== undefined) job.percent = status.percent;
  job.nextPollAt = Date.now() + (status.retryAfterSeconds ?? pollSeconds) * 1000;
}

const refreshRequired = Symbol('refresh_required');

async function advance(
  job: Job,
  waitSeconds: number,
  today: ISODate,
  hardLimit: number,
  caller: AbortSignal,
  deadline: AbortSignal,
  defaultPart?: string,
): Promise<ExportResult | typeof refreshRequired> {
  const api = getNormattivaClient();
  const signal = AbortSignal.any([caller, deadline]);
  if (job.active) return busy(job.act, job);
  job.active = true;
  try {
    if (job.state.phase === 'submit') {
      const filters = exportFilters(job.act);
      if (!filters) {
        throw validationError(
          'Normattiva did not supply an act type, enactment date and number that uniquely identify an export.',
          { reason: 'invalid_selection' },
        );
      }
      const submission = await api.submitExport(filters, signal);
      if (submission.status === 'busy') {
        job.state = { phase: 'failed' };
        return busy(job.act, undefined, submission.retryAfterSeconds);
      }
      job.state = { phase: 'confirm', providerToken: submission.token };
    }
    let pollUntil: number | undefined;
    while ('providerToken' in job.state) {
      signal.throwIfAborted();
      const state: Extract<ProviderState, { providerToken: string }> = job.state;
      const { phase, providerToken } = state;
      if (phase === 'download') {
        const observedAt = Date.now();
        const zip = await api.downloadZip(providerToken, signal);
        const archive = await readExportArchive(zip, job.act, today, signal);
        if (archive.extracted_on !== today) {
          job.state = { phase: 'failed' };
          return refreshRequired;
        }
        job.state = {
          phase: 'ready',
          extractedOn: archive.extracted_on,
          expressionDate: archive.document.expression_date,
        };
        cacheCurrentExport(job.act, archive, observedAt);
        return ready(job.act, archive, job.annex, defaultPart);
      }
      if (phase === 'confirm') {
        job.state = { phase: 'confirm_unknown', providerToken };
        let confirmed: NormattivaExportStatus;
        try {
          confirmed = await api.confirmExport(providerToken, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof McpError) || error.data?.retryable !== true) throw error;
          if (error.data.reason === 'upstream_rate_limited') throw error;
          continue;
        }
        if (confirmed.status === 'busy') return busy(job.act, job, confirmed.retryAfterSeconds);
        if (confirmed.status === 'ready') {
          job.state = { phase: 'download', providerToken };
          continue;
        }
        noteStatus(job, confirmed);
        // A 200/202 status response confirms that the provider accepted this operation.
        job.state = { phase: 'poll', providerToken };
        continue;
      }
      pollUntil ??= Math.min(hardLimit, Date.now() + waitSeconds * 1000);
      const nextPoll = Math.max(Date.now(), job.nextPollAt);
      if (nextPoll >= pollUntil) return pending(job, defaultPart);
      const wait = nextPoll - Date.now();
      if (wait > 0) await delay(wait, undefined, { signal });
      const pollSignal = AbortSignal.any([
        signal,
        AbortSignal.timeout(Math.max(1, pollUntil - Date.now())),
      ]);
      let status: NormattivaExportStatus;
      try {
        status = await api.exportStatus(providerToken, pollSignal);
      } catch (error) {
        signal.throwIfAborted();
        if (pollSignal.aborted) return pending(job, defaultPart);
        throw error;
      }
      if (status.status === 'ready') {
        job.state = { phase: 'download', providerToken };
        continue;
      }
      if (status.status === 'busy') return busy(job.act, job, status.retryAfterSeconds);
      noteStatus(job, status);
      job.state = {
        phase: phase === 'confirm_unknown' && status.state === 0 ? 'confirm' : 'poll',
        providerToken,
      };
    }
    throw new Error('Cannot advance a terminal export job.');
  } catch (error) {
    if (caller.aborted) throw caller.reason;
    if (deadline.aborted && 'providerToken' in job.state) return pending(job, defaultPart);
    if (
      error instanceof McpError &&
      error.data?.retryable === true &&
      'providerToken' in job.state
    ) {
      throw error;
    }
    job.state = { phase: 'failed' };
    // The provider job is terminal. Only a fresh export by act identifier can be retried.
    if (error instanceof McpError && error.data?.reason === 'export_failed') {
      throw serviceUnavailable(
        error.message,
        { reason: 'export_failed', retryable: true, retryAfter: pollSeconds },
        { cause: error },
      );
    }
    if (deadline.aborted)
      throw serviceUnavailable(
        'Normattiva did not provide an export token before the call deadline.',
        { reason: 'upstream_unavailable', retryable: true },
      );
    throw error;
  } finally {
    job.active = false;
    if (job.state.phase === 'submit' || job.state.phase === 'failed') remove(job);
  }
}

/** Start or resume a bounded current export with the same opaque tokens across both tools. */
export async function getExport(input: ExportInput, caller: AbortSignal): Promise<ExportResult> {
  caller.throwIfAborted();
  if ((input.act === undefined) === (input.job_token === undefined)) {
    throw validationError('Pass exactly one of act or job_token.', { reason: 'invalid_selection' });
  }
  const deadline = AbortSignal.timeout(deadlineMs);
  const hardLimit = Date.now() + deadlineMs;
  const signal = AbortSignal.any([caller, deadline]);
  const today = romeToday();
  sweep();
  let act: VerifiedActIdentity;
  let job: Job | undefined;
  let annex: number | undefined;
  let defaultPart: string | undefined;
  if (input.job_token) {
    job = jobs.get(input.job_token);
    if (!job || (job.owner !== undefined && job.owner !== input.owner)) throw expired();
    act = job.act;
    annex = job.annex;
    if (job.active) return busy(act, job);
  } else {
    if (!input.act)
      throw validationError('Pass one act or job_token.', { reason: 'invalid_selection' });
    // Read raw annex/printedAnnex directly because resolveAct() omits bare alias annexes and already shifts provision.annex.
    const parsed = parseCitation(input.act);
    const found = await resolveAct(input.act, signal);
    if (found.status === 'ambiguous')
      return {
        status: 'ambiguous',
        candidates: found.candidates,
        guidance: found.guidance,
        source: SOURCE,
      };
    if (found.status === 'not_found')
      return {
        status: 'not_found',
        found: false,
        reason: found.reason,
        ...(found.candidates && { candidates: found.candidates }),
        guidance: found.guidance,
        source: SOURCE,
      };
    if (found.date_selection) {
      throw validationError(
        'Current exports accept an unversioned act reference. Use italylaw_get_provision for original or dated article text.',
        {
          reason: 'invalid_selection',
        },
      );
    }
    act = found.act;
    if (
      (parsed.kind === 'citation' || parsed.kind === 'coordinates') &&
      parsed.annex !== undefined
    ) {
      const printed = parsed.printedAnnex === true;
      const { annex: resolvedAnnex, shifted } = resolvePrintedAnnex(act, parsed.annex, printed);
      if (resolvedAnnex !== undefined && (!printed || shifted) && isCodeAnnex(act, resolvedAnnex)) {
        annex = resolvedAnnex;
      }
    }
    if (found.provision && input.part === undefined) {
      defaultPart = found.provision.suffix
        ? `art. ${found.provision.article}-${found.provision.suffix}`
        : `art. ${found.provision.article}`;
    }
  }
  if (job) job.validating++;
  let reusable: ExportArchive | undefined;
  try {
    reusable = await getValidatedExport(act, today, signal);
  } finally {
    if (job) job.validating--;
  }
  if (job && jobs.get(job.token) !== job) throw expired();
  if (input.job_token && job?.state.phase === 'ready' && job.state.extractedOn === today) {
    if (reusable?.document.expression_date !== job.state.expressionDate) {
      remove(job);
      throw expired();
    }
  }
  if (reusable) return ready(act, reusable, annex, defaultPart);

  const owner = job ? job.owner : input.owner;
  const key = keyFor(owner, act, annex);
  if (!job && key !== undefined) job = byAct.get(key);
  if (job?.state.phase === 'ready') {
    remove(job);
    job = undefined;
  }
  job ??= makeJob(act, owner, annex);
  if (!job) return busy(act);
  const first = await advance(
    job,
    input.wait_seconds,
    today,
    hardLimit,
    caller,
    deadline,
    defaultPart,
  );
  if (first !== refreshRequired) return first;
  const replacement =
    (key !== undefined ? byAct.get(key) : undefined) ?? makeJob(act, owner, annex);
  if (!replacement) return busy(act);
  const refreshed = await advance(
    replacement,
    input.wait_seconds,
    today,
    hardLimit,
    caller,
    deadline,
    defaultPart,
  );
  if (refreshed !== refreshRequired) return refreshed;
  throw serviceUnavailable('Normattiva returned an export from an earlier extraction day.', {
    reason: 'upstream_unavailable',
    retryable: true,
  });
}
