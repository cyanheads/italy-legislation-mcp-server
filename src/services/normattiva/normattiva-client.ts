/**
 * @fileoverview Typed operations for the public Normattiva Open Data API.
 * @module services/normattiva/normattiva-client
 */

import { notFound, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import {
  blankArticleMissSchema,
  collectionsSchema,
  detailEnvelopeSchema,
  errorEnvelopeSchema,
  exportStatusSchema,
  exportTokenSchema,
  type NormattivaAdvancedSearch,
  type NormattivaChangeWindow,
  type NormattivaCollection,
  type NormattivaCoordinatesRequest,
  type NormattivaDetailResult,
  type NormattivaExportFilters,
  type NormattivaExportStatus,
  type NormattivaSearchPage,
  type NormattivaSimpleSearch,
  searchPageSchema,
} from './normattiva-dto.js';
import {
  ConnectionReset,
  httpFailure,
  invalidResponse,
  NormattivaTransport,
  type NormattivaTransportOptions,
  readBytes,
  readJson,
  readRetryAfter,
  unsafeExport,
  validate,
} from './normattiva-transport.js';

const origin = 'https://api.normattiva.it';
const apiPrefix = '/t/normattiva.api/bff-opendata/v1/api/v1';
const downloadPrefix = '/t/normattiva.api/file-download/v1/download/';
const errorLimitBytes = 64 * 1024;
const zipLimitBytes = 64 * 1024 * 1024;

const submitPath = '/ricerca-asincrona/nuova-ricerca';
const confirmPath = '/ricerca-asincrona/conferma-ricerca';
const urnPath = '/atto/dettaglio-atto-urn';

type Busy = { status: 'busy'; retryAfterSeconds?: number };
type SubmitResult = { status: 'submitted'; token: string } | Busy;
type ChangeResult = NormattivaSearchPage | { overflow: true };

class UrnRefused extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('Normattiva URN requests are temporarily unavailable.');
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Normattiva operations sharing one outbound request queue and an URN-only reset cooldown. */
export class NormattivaClient {
  private readonly transport: NormattivaTransport;
  private readonly urnCooldownMs: number;
  private urnRetryAt = 0;
  private urnProbe = false;

  constructor(options: NormattivaTransportOptions = {}) {
    this.transport = new NormattivaTransport(options);
    this.urnCooldownMs = options.urnCooldownMs ?? 180_000;
  }

  /** Searches text with all words or a quoted phrase, optionally filtered by type and year. */
  simpleSearch(input: NormattivaSimpleSearch, signal: AbortSignal): Promise<NormattivaSearchPage> {
    return this.search('/ricerca/semplice', input, signal);
  }

  /** Searches with structured legal metadata filters. */
  advancedSearch(
    input: NormattivaAdvancedSearch,
    signal: AbortSignal,
  ): Promise<NormattivaSearchPage> {
    return this.search('/ricerca/avanzata', input, signal);
  }

  private search(
    path: string,
    input: NormattivaSimpleSearch | NormattivaAdvancedSearch,
    signal: AbortSignal,
  ): Promise<NormattivaSearchPage> {
    return this.transport.read(
      (attemptSignal) =>
        this.request(
          path,
          attemptSignal,
          async (response, bodySignal) => {
            if (response.status !== 200) throw httpFailure(response);
            return validate(searchPageSchema, await readJson(response, bodySignal));
          },
          { method: 'POST', body: input },
        ),
      signal,
    );
  }

  /** Reads one change-feed window and reports the provider's bisection signal. */
  changes(input: NormattivaChangeWindow, signal: AbortSignal): Promise<ChangeResult> {
    return this.transport.read(
      (attemptSignal) =>
        this.request<ChangeResult>(
          '/ricerca/aggiornati',
          attemptSignal,
          async (response, bodySignal) => {
            if (response.status !== 200 && response.status !== 400 && response.status !== 422) {
              throw httpFailure(response);
            }
            const json = await readJson(
              response,
              bodySignal,
              response.status === 200 ? undefined : errorLimitBytes,
            );
            if (providerCode(json) === '1502') return { overflow: true };
            if (response.status !== 200) throw httpFailure(response);
            const result = validate(searchPageSchema, json);
            return result.numeroAttiTrovati === 7_000 || result.listaAtti.length === 7_000
              ? { overflow: true }
              : result;
          },
          { method: 'POST', body: input },
        ),
      signal,
    );
  }

  /** Reads a complete URN and recognizes article-specific diagnostics only for verified publications. */
  async detailUrn(
    input: { urn: string },
    signal: AbortSignal,
    { verifiedArticle = false }: { verifiedArticle?: boolean } = {},
  ): Promise<NormattivaDetailResult> {
    signal.throwIfAborted();
    let probing = false;
    let resets = 0;
    const refuse = () =>
      new UrnRefused(Math.max(1, Math.ceil((this.urnRetryAt - Date.now()) / 1000)));
    try {
      if (this.urnRetryAt > Date.now() || this.urnProbe) throw refuse();
      return await this.transport.read(async (attemptSignal) => {
        try {
          return await this.request(
            urnPath,
            attemptSignal,
            (response, bodySignal) => readDetail(response, bodySignal, verifiedArticle),
            { method: 'POST', body: input },
            () => {
              if (this.urnRetryAt > Date.now() || (this.urnProbe && !probing)) throw refuse();
              if (this.urnRetryAt > 0) {
                this.urnProbe = true;
                probing = true;
              }
            },
          );
        } catch (error) {
          if (!(error instanceof ConnectionReset)) throw error;
          resets += 1;
          if (!probing && resets === 1) throw error;
          this.urnRetryAt = Date.now() + this.urnCooldownMs;
          throw refuse();
        }
      }, signal);
    } catch (error) {
      if (!(error instanceof UrnRefused)) throw error;
      return { status: 'upstream_refused', retryAfterSeconds: error.retryAfterSeconds };
    } finally {
      if (probing) {
        this.urnProbe = false;
        if (resets === 0 && !signal.aborted) this.urnRetryAt = 0;
      }
    }
  }

  /** Reads the selected article at exact Gazzetta publication coordinates. */
  detailCoordinates(
    input: NormattivaCoordinatesRequest,
    signal: AbortSignal,
  ): Promise<NormattivaDetailResult> {
    return this.transport.read(
      (attemptSignal) =>
        this.request('/atto/dettaglio-atto', attemptSignal, readDetail, {
          method: 'POST',
          body: input,
        }),
      signal,
    );
  }

  /** Lists the variants of predefined bulk collections. */
  collections(signal: AbortSignal): Promise<NormattivaCollection[]> {
    return this.transport.read(
      (attemptSignal) =>
        this.request(
          '/collections/collection-predefinite',
          attemptSignal,
          async (response, bodySignal) => {
            if (response.status !== 200) throw httpFailure(response);
            return validate(collectionsSchema, await readJson(response, bodySignal));
          },
        ),
      signal,
    );
  }

  /** Submits a current one-act AKN export. Submit is never replayed by the client. */
  submitExport(input: NormattivaExportFilters, signal: AbortSignal): Promise<SubmitResult> {
    return this.request<SubmitResult>(
      submitPath,
      signal,
      async (response, bodySignal) => {
        if (isBusy(response)) return busy(response);
        if (response.status !== 202 && response.status !== 200) throw httpFailure(response);
        const token = new TextDecoder().decode(await readBytes(response, bodySignal, 256)).trim();
        return { status: 'submitted', token: validate(exportTokenSchema, token) };
      },
      {
        method: 'POST',
        body: {
          formato: 'AKN',
          tipoRicerca: 'A',
          richiestaExport: 'V',
          parametriRicerca: { ...input, limitaAnniVigenza: false },
        },
      },
    );
  }

  /** Confirms a submitted export once. After transport failure the service must check status. */
  confirmExport(token: string, signal: AbortSignal): Promise<NormattivaExportStatus> {
    const downloadPath = exportDownloadPath(token);
    return this.request(
      confirmPath,
      signal,
      (response, bodySignal) => readExportStatus(response, bodySignal, downloadPath, true),
      { method: 'PUT', body: { token } },
    );
  }

  /** Reads the export state and validates any ready redirect against the same token. */
  exportStatus(token: string, signal: AbortSignal): Promise<NormattivaExportStatus> {
    const downloadPath = exportDownloadPath(token);
    return this.transport.read(
      (attemptSignal) =>
        this.request(
          `/ricerca-asincrona/check-status/${token}`,
          attemptSignal,
          (response, bodySignal) => readExportStatus(response, bodySignal, downloadPath, false),
        ),
      signal,
    );
  }

  /** Downloads a ZIP from the approved same-origin file service or direct API response. */
  downloadZip(token: string, signal: AbortSignal): Promise<Uint8Array> {
    const path = exportDownloadPath(token);
    return this.transport.read(async (attemptSignal) => {
      const outcome = await this.request(path, attemptSignal, async (response, bodySignal) =>
        response.status === 302
          ? {
              location: validateFileLocation(
                response.headers.get('Location'),
                `${origin}${apiPrefix}${path}`,
              ),
            }
          : { bytes: await readZip(response, bodySignal) },
      );
      if ('bytes' in outcome) return outcome.bytes;
      return this.transport.exchange(
        outcome.location,
        { headers: headers() },
        attemptSignal,
        readZip,
      );
    }, signal);
  }

  private request<T>(
    path: string,
    signal: AbortSignal,
    consume: (response: Response, signal: AbortSignal) => Promise<T>,
    input?: { method: 'POST' | 'PUT'; body: object },
    beforeFetch?: () => void,
  ): Promise<T> {
    return this.transport.exchange(
      `${origin}${apiPrefix}${path}`,
      {
        headers: headers(Boolean(input)),
        ...(input && { method: input.method, body: JSON.stringify(input.body) }),
      },
      signal,
      consume,
      beforeFetch,
    );
  }
}

const client = new NormattivaClient();

/** Returns the client shared by the server's Normattiva services. */
export function getNormattivaClient(): NormattivaClient {
  return client;
}

function headers(json = false): Record<string, string> {
  return {
    'User-Agent':
      'italy-legislation-mcp-server (https://github.com/cyanheads/italy-legislation-mcp-server)',
    ...(json && { 'Content-Type': 'application/json' }),
  };
}

const diagnosticStart = /\bdataPubblicazioneGazzetta:/;
const diagnosticCodeKey = /\bcodiceRedazionale:/;
const diagnosticArticleKey = /\bidArticolo:/;
const diagnosticCodeValue = /^[ \t]*([A-Za-z0-9]+)(?=$|[\s,;)]|\.(?!\.))/;

/**
 * Match Normattiva's 404 article-miss debug string in linear time and extract its
 * `codiceRedazionale` strictly for internal publication comparison (never surfaced in errors).
 */
function parseArticleMissDiagnostic(
  diagnostic: string,
): { codiceRedazionale?: string } | undefined {
  const start = diagnosticStart.exec(diagnostic);
  if (!start) return undefined;
  const afterStart = diagnostic.slice(start.index + start[0].length);
  const codeKey = diagnosticCodeKey.exec(afterStart);
  if (!codeKey) return undefined;
  const afterCode = afterStart.slice(codeKey.index + codeKey[0].length);
  if (!diagnosticArticleKey.test(afterCode)) return undefined;
  const value = diagnosticCodeValue.exec(afterCode)?.[1];
  const codiceRedazionale = value && value.toLowerCase() !== 'null' ? value : undefined;
  return codiceRedazionale ? { codiceRedazionale } : {};
}

async function readDetail(
  response: Response,
  signal: AbortSignal,
  verifiedArticle = false,
): Promise<NormattivaDetailResult> {
  if (verifiedArticle && response.status === 400) {
    // The HTTP status already establishes rejection if the optional diagnostic is unreadable.
    const diagnosticSignal = AbortSignal.any([signal, AbortSignal.timeout(2_000)]);
    let diagnostic: unknown;
    try {
      diagnostic = await readJson(response, diagnosticSignal, errorLimitBytes);
    } catch {
      throw httpFailure(response);
    }
    if (providerCode(diagnostic) === '1003') return { status: 'unsupported_address' };
    throw httpFailure(response);
  }
  if (response.status !== 200 && response.status !== 404) throw httpFailure(response);
  const json = await readJson(
    response,
    signal,
    response.status === 200 ? undefined : errorLimitBytes,
  );
  const envelope = validate(detailEnvelopeSchema, json);
  if (response.status === 404) {
    const diagnostic = envelope.message?.trim() || envelope.data?.message?.trim() || '';
    const debugMiss = parseArticleMissDiagnostic(diagnostic);
    if (
      (verifiedArticle && blankArticleMissSchema.safeParse(json).success) ||
      /^nessun articolo trovato[.!]?$/i.test(diagnostic) ||
      debugMiss
    ) {
      return {
        status: 'not_found',
        reason: 'article_absent',
        ...(debugMiss?.codiceRedazionale && { codiceRedazionale: debugMiss.codiceRedazionale }),
      };
    }
    if (envelope.code === '404' && /^atto non trovato[.!]?$/i.test(diagnostic)) {
      return { status: 'not_found', reason: 'unknown_act' };
    }
    throw httpFailure(response);
  }
  const { atto, lista } = envelope.data ?? {};
  if (envelope.success !== false && atto && atto.articoloHtml?.trim()) {
    return { status: 'found', act: { ...atto, articoloHtml: atto.articoloHtml } };
  }
  if (atto === null && lista && lista.length > 1) return { status: 'ambiguous', candidates: lista };
  throw invalidResponse();
}

function providerCode(json: unknown): string | undefined {
  const error = errorEnvelopeSchema.safeParse(json);
  return error.success && error.data.code != null ? String(error.data.code) : undefined;
}

function exportDownloadPath(token: string): string {
  return `/collections/download/collection-asincrona/${validate(exportTokenSchema, token)}`;
}

function isBusy(response: Response): boolean {
  return response.status === 503 || response.status === 529;
}

function busy(response: Response): Busy {
  const retryAfterSeconds = readRetryAfter(response);
  return { status: 'busy', ...(retryAfterSeconds !== undefined && { retryAfterSeconds }) };
}

async function readExportStatus(
  response: Response,
  signal: AbortSignal,
  downloadPath: string,
  confirming: boolean,
): Promise<NormattivaExportStatus> {
  if (isBusy(response)) return busy(response);
  if (response.status === 303 && !confirming) {
    const target = approvedUrl(response.headers.get('x-ipzs-location'), origin);
    if (target.pathname !== `${apiPrefix}${downloadPath}` || target.search) throw unsafeExport();
    return { status: 'ready' };
  }
  if (response.status === 200 || response.status === 202) {
    const json = await readJson(response, signal, errorLimitBytes);
    if (providerCode(json) === '1204') throw expiredJob();
    const status = validate(exportStatusSchema, json);
    const percent = status.percentuale == null ? {} : { percent: status.percentuale };
    switch (status.stato) {
      case 0:
      case 1:
      case 2:
      case 6: {
        const retryAfterSeconds = readRetryAfter(response);
        return {
          status: 'pending',
          state: status.stato,
          ...percent,
          ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
        };
      }
      case 3:
        throw invalidResponse(); // Ready status is established by the validated 303 redirect.
      case 4:
        throw failedExport();
      case 5:
        return busy(response);
    }
  }
  if (response.status === 400 || response.status === 404 || response.status === 422) {
    if (providerCode(await readJson(response, signal, errorLimitBytes)) === '1204')
      throw expiredJob();
  }
  if (confirming && (response.status === 204 || [400, 404, 422].includes(response.status))) {
    throw failedExport();
  }
  if (response.status >= 300 && response.status < 400) throw unsafeExport();
  throw httpFailure(response);
}

function expiredJob() {
  return notFound('Normattiva no longer recognizes the export job.', {
    reason: 'expired_export_job',
    retryable: false,
  });
}

function failedExport() {
  return serviceUnavailable('Normattiva failed to prepare the export.', {
    reason: 'export_failed',
    retryable: false,
  });
}

function approvedUrl(raw: string | null, base: string): URL {
  if (
    !raw ||
    raw.includes('\\') ||
    [...raw].some((char) => char.charCodeAt(0) < 33 || char.charCodeAt(0) === 127)
  ) {
    throw unsafeExport();
  }
  const url = URL.parse(raw, base);
  if (!url || url.origin !== origin || url.username || url.password || url.hash) {
    throw unsafeExport();
  }
  return url;
}

function validateFileLocation(raw: string | null, base: string): string {
  const url = approvedUrl(raw, base);
  const segment = url.pathname.slice(downloadPrefix.length);
  if (!url.pathname.startsWith(downloadPrefix) || !segment || /\/|%2f|%5c/i.test(segment)) {
    throw unsafeExport();
  }
  return url.href;
}

async function readZip(response: Response, signal: AbortSignal): Promise<Uint8Array> {
  if (response.status >= 300 && response.status < 400) throw unsafeExport();
  if (response.status === 400 || response.status === 404 || response.status === 422) {
    if (providerCode(await readJson(response, signal, errorLimitBytes)) === '1204')
      throw expiredJob();
  }
  if (response.status !== 200) throw httpFailure(response);
  const bytes = await readBytes(response, signal, zipLimitBytes, unsafeExport);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw unsafeExport();
  }
  return bytes;
}
