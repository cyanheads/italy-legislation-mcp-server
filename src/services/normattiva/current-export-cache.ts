/**
 * @fileoverview Bounded current export cache and change-feed validation.
 * @module services/normattiva/current-export-cache
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { type ActCoordinates, type ISODate, romeToday } from '../../domain/contracts.js';
import { actCoordinatesKey } from '../../domain/reference.js';
import type { ExportArchive } from './export-archive.js';
import { getNormattivaClient } from './normattiva-client.js';

const validationIntervalMs = 10 * 60 * 1000;
const maxCachedBytes = 32 * 1024 * 1024;
const maxEntries = 48;
const overlapMs = 30_000;
const dayMs = 86_400_000;

interface CacheRecord extends ExportArchive {
  validatedAt: number;
}
const records = new Map<string, CacheRecord>();
const leaderCanceled = Symbol('leader canceled');
type CheckResult = CacheRecord | undefined | typeof leaderCanceled;
const checking = new Map<string, Promise<CheckResult>>();
let cachedBytes = 0;

function remove(key: string): void {
  const record = records.get(key);
  if (!record) return;
  records.delete(key);
  cachedBytes -= record.sizeBytes;
}

/** Store the latest validated expression for an exact GU identity. */
export function cacheCurrentExport(
  coordinates: ActCoordinates,
  archive: ExportArchive,
  observedAt: number,
): void {
  const key = actCoordinatesKey(coordinates);
  remove(key);
  if (archive.sizeBytes > maxCachedBytes) return;
  for (const [oldKey, entry] of records) {
    if (entry.extracted_on !== archive.extracted_on || Date.now() - entry.validatedAt >= dayMs)
      remove(oldKey);
  }
  for (const oldKey of records.keys()) {
    if (records.size < maxEntries && cachedBytes + archive.sizeBytes <= maxCachedBytes) break;
    remove(oldKey);
  }
  records.set(key, { ...archive, validatedAt: observedAt });
  cachedBytes += archive.sizeBytes;
}

function freshRecord(key: string, today: ISODate): CacheRecord | undefined {
  const record = records.get(key);
  return record?.extracted_on === today && Date.now() - record.validatedAt < validationIntervalMs
    ? record
    : undefined;
}

/**
 * Read today's text from a currently validated cache entry without making any upstream request.
 * An act still in vacatio legis has no text in force today, so its export is withheld here.
 */
export function readFreshExport(
  coordinates: ActCoordinates,
  today: ISODate,
): ExportArchive | undefined {
  const record = freshRecord(actCoordinatesKey(coordinates), today);
  return record && record.document.expression_date <= today ? record : undefined;
}

/** Drop cached text when the change feed confirms newer material. */
export function observeChange(coordinates: ActCoordinates, lastModified: ISODate): void {
  const key = actCoordinatesKey(coordinates);
  const record = records.get(key);
  if (record && lastModified >= record.extracted_on) remove(key);
}

const dtf = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Rome',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZoneName: 'longOffset',
});

function feedInstant(ms: number): string {
  const parts = new Map(dtf.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}T${parts.get('hour')}:${parts.get('minute')}:${parts.get('second')}${parts.get('timeZoneName')?.replace(/^GMT/, '')}`;
}

async function checkChanges(
  key: string,
  record: CacheRecord,
  signal: AbortSignal,
): Promise<CacheRecord | undefined> {
  const checkedAt = Date.now();
  const start = record.validatedAt - overlapMs;
  const page = await getNormattivaClient().changes(
    {
      dataInizioAggiornamento: feedInstant(start),
      dataFineAggiornamento: feedInstant(checkedAt),
    },
    signal,
  );
  signal.throwIfAborted();
  if (records.get(key) !== record) return undefined;
  if ('overflow' in page || page.listaAtti.length < page.numeroAttiTrovati) return undefined;
  const startDay = romeToday(new Date(start));
  if (
    page.listaAtti.some(
      (row) =>
        actCoordinatesKey({
          data_gu: row.dataGU,
          codice_redazionale: row.codiceRedazionale,
        }) === key &&
        (!row.dataUltimaModifica || row.dataUltimaModifica >= startDay),
    )
  ) {
    remove(key);
    return undefined;
  }
  record.validatedAt = checkedAt;
  return record;
}

function waitForCheck(check: Promise<CheckResult>, signal: AbortSignal): Promise<CheckResult> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    check.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}

/** Reuse same-day data only when the change feed validates the latest observation. */
export async function getValidatedExport(
  coordinates: ActCoordinates,
  today: ISODate,
  signal: AbortSignal,
): Promise<ExportArchive | undefined> {
  const key = actCoordinatesKey(coordinates);
  while (true) {
    signal.throwIfAborted();
    const fresh = freshRecord(key, today);
    if (fresh) return fresh;
    const record = records.get(key);
    if (!record || record.extracted_on !== today) return undefined;
    const existing = checking.get(key);
    if (existing) {
      const joined = await waitForCheck(existing, signal);
      signal.throwIfAborted();
      if (joined !== leaderCanceled) return joined;
      continue;
    }
    const check = checkChanges(key, record, signal)
      .catch((error: unknown): CheckResult => {
        if (signal.aborted) return leaderCanceled;
        if (
          error instanceof McpError &&
          error.data?.retryable === true &&
          error.data.reason !== 'upstream_rate_limited'
        )
          return;
        throw error;
      })
      .finally(() => {
        checking.delete(key);
      });
    checking.set(key, check);
    const result = await check;
    signal.throwIfAborted();
    if (result !== leaderCanceled) return result;
  }
}
