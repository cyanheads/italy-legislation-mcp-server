/**
 * @fileoverview Normattiva protocol, cancellation, pacing, and export state boundaries.
 * @module tests/services/normattiva/normattiva-client.test
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NormattivaClient } from '@/services/normattiva/normattiva-client.js';

const origin = 'https://api.normattiva.it';
const prefix = '/t/normattiva.api/bff-opendata/v1/api/v1';
const token = '00000000-0000-4000-8000-000000000001';
const download = `${prefix}/collections/download/collection-asincrona/${token}`;
const file = '/t/normattiva.api/file-download/v1/download/example.zip';
const urn = { urn: 'urn:nir:stato:legge:2000-01-01;1~art01@originale' };
const filters = {
  filtriMap: { codice_tipo_provvedimento: 'PLE' },
  numeroProvvedimento: 1,
  annoProvvedimento: 2000,
};
const signal = new AbortController().signal;

function responses(...queue: Response[]) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const response = queue.shift();
    if (!response) throw new Error('Unexpected request beyond the fixture sequence.');
    return response;
  });
  return { fetch, client: new NormattivaClient({ fetch, minStartGapMs: 0 }) };
}

afterEach(() => vi.useRealTimers());

describe('Normattiva detail', () => {
  it('requests a literal URN and preserves sparse candidates in order', async () => {
    const candidates = [{ titolo: 'Prima', codiceRedazionale: '000G0001' }, { titolo: 'Seconda' }];
    const { client, fetch } = responses(
      Response.json({ success: true, data: { atto: null, lista: candidates } }),
    );
    await expect(client.detailUrn(urn, signal)).resolves.toEqual({
      status: 'ambiguous',
      candidates,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${origin}${prefix}/atto/dettaglio-atto-urn`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(urn),
        redirect: 'manual',
      }),
    );
  });

  it.each([
    ['Atto non trovato.', { status: 'not_found', reason: 'unknown_act' }],
    [
      'Articolo non trovato. dataPubblicazioneGazzetta:2000-01-05 codiceRedazionale:000G0001 idArticolo:1',
      { status: 'not_found', reason: 'article_absent', codiceRedazionale: '000G0001' },
    ],
  ])('normalizes recognized 404 diagnostic %s', async (message, expected) => {
    const { client } = responses(
      Response.json({ code: '404', data: { message } }, { status: 404 }),
    );
    await expect(client.detailUrn(urn, signal)).resolves.toEqual(expected);
  });

  it('extracts strict codiceRedazionale from 404 diagnostics without leaking it on errors', async () => {
    const coords = {
      codiceRedazionale: '23G00044',
      dataGU: '2023-03-31',
      idArticolo: 1,
      sottoArticolo: 1,
      sottoArticolo1: 0,
    };
    const { client } = responses(
      Response.json(
        {
          message:
            'dataPubblicazioneGazzetta:Thu Apr 13 00:00:00 CEST 2023 codiceRedazionale:23A02179 idArticolo:1 idSottoArticolo:1 idSottoArticolo1:null artP:2',
          code: null,
        },
        { status: 404 },
      ),
      Response.json(
        {
          message:
            'dataPubblicazioneGazzetta:Fri Mar 31 00:00:00 CEST 2023 codiceRedazionale:23G00044 idArticolo:1 idSottoArticolo:1 idSottoArticolo1:null flagTipoArticolo:99',
          code: null,
        },
        { status: 404 },
      ),
      Response.json(
        {
          message: 'dataPubblicazioneGazzetta:2023-04-13 codiceRedazionale: 23a02179, idArticolo:1',
          code: null,
        },
        { status: 404 },
      ),
      Response.json({ message: 'Nessun articolo trovato', code: null }, { status: 404 }),
      Response.json({ message: 'Nessun articolo trovato', code: null }, { status: 404 }),
      Response.json({ message: '', code: null }, { status: 404 }),
      ...['23A…', '23A...', '…02179', 'null', '23A-1', ''].map((bad) =>
        Response.json(
          {
            message: `dataPubblicazioneGazzetta:2023-04-13 codiceRedazionale:${bad} idArticolo:1`,
            code: null,
          },
          { status: 404 },
        ),
      ),
      Response.json(
        { code: '404', message: 'Route missing codiceRedazionale:SECRET99' },
        { status: 404 },
      ),
    );
    await expect(client.detailUrn(urn, signal)).resolves.toEqual({
      status: 'not_found',
      reason: 'article_absent',
      codiceRedazionale: '23A02179',
    });
    await expect(client.detailCoordinates(coords, signal)).resolves.toEqual({
      status: 'not_found',
      reason: 'article_absent',
      codiceRedazionale: '23G00044',
    });
    await expect(client.detailUrn(urn, signal)).resolves.toEqual({
      status: 'not_found',
      reason: 'article_absent',
      codiceRedazionale: '23a02179',
    });
    await expect(client.detailUrn(urn, signal)).resolves.toEqual({
      status: 'not_found',
      reason: 'article_absent',
    });
    await expect(client.detailCoordinates(coords, signal)).resolves.toEqual({
      status: 'not_found',
      reason: 'article_absent',
    });
    await expect(client.detailUrn(urn, signal, { verifiedArticle: true })).resolves.toEqual({
      status: 'not_found',
      reason: 'article_absent',
    });
    for (let i = 0; i < 6; i++) {
      const miss = await client.detailUrn(urn, signal);
      expect(miss).toEqual({ status: 'not_found', reason: 'article_absent' });
      expect('codiceRedazionale' in miss).toBe(false);
    }
    const rejected = await client.detailUrn(urn, signal).catch((error: unknown) => error);
    expect(rejected).toMatchObject({ data: { reason: 'upstream_rejected' } });
    expect(String(rejected)).not.toContain('SECRET99');
    expect(JSON.stringify(rejected)).not.toContain('SECRET99');
  });

  it('forwards extended coordinates fields (flagTipoArticolo, tipoDettaglio, sottoArticolo1) verbatim', async () => {
    const payload = {
      dataGU: '2023-03-31',
      codiceRedazionale: '23G00044',
      idArticolo: 416,
      sottoArticolo: 19,
      sottoArticolo1: 20,
      flagTipoArticolo: 2,
      tipoDettaglio: 'originario' as const,
    };
    const act = { titolo: 'Atto', articoloHtml: '<h2 class="article-num-akn">Art. 416</h2>' };
    const { client, fetch } = responses(Response.json({ data: { atto: act } }));
    await expect(client.detailCoordinates(payload, signal)).resolves.toEqual({
      status: 'found',
      act,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${origin}${prefix}/atto/dettaglio-atto`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    );
  });

  it('rejects an empty found article and leaves an unrelated 404 as an upstream error', async () => {
    const { client, fetch } = responses(
      Response.json({ data: { atto: { titolo: 'Atto', articoloHtml: ' ' } } }),
      Response.json({ code: '404', message: 'Route missing' }, { status: 404 }),
    );
    await expect(client.detailUrn(urn, signal)).rejects.toMatchObject({
      data: { reason: 'unexpected_upstream_response' },
    });
    await expect(client.detailUrn(urn, signal)).rejects.toMatchObject({
      data: { reason: 'upstream_rejected' },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('preserves other HTTP 400 failures on detail routes', async () => {
    const rejected = { data: { reason: 'upstream_rejected', retryable: false } };
    const badUrn = () => Response.json({ code: '1003' }, { status: 400 });
    const { client } = responses(
      badUrn(),
      badUrn(),
      Response.json({ code: '1004' }, { status: 400 }),
      new Response('Bad Request', { status: 400 }),
    );
    await expect(client.detailUrn(urn, signal)).rejects.toMatchObject(rejected);
    await expect(
      client.detailCoordinates(
        {
          codiceRedazionale: '000G0001',
          dataGU: '2000-01-05',
          idArticolo: 1,
          sottoArticolo: 1,
          sottoArticolo1: 0,
        },
        signal,
      ),
    ).rejects.toMatchObject(rejected);
    for (let i = 0; i < 2; i++) {
      await expect(client.detailUrn(urn, signal, { verifiedArticle: true })).rejects.toMatchObject(
        rejected,
      );
    }
  });

  it.each(['diagnostic budget', 'request budget', 'caller'] as const)(
    'cancels a stalled verified 400 body on %s abort',
    async (source) => {
      const budget = new AbortController();
      const caller = new AbortController();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const budgetMs = source === 'request budget' ? 20_000 : 2_000;
      const stub = vi
        .spyOn(AbortSignal, 'timeout')
        .mockImplementation((ms) => (ms === budgetMs ? budget.signal : timeout(ms)));
      const reading = Promise.withResolvers<void>();
      const cancel = vi.fn();
      // A zero high-water mark starts pull only after readDetail acquires the reader.
      const body = new ReadableStream<Uint8Array>(
        {
          pull() {
            reading.resolve();
          },
          cancel,
        },
        { highWaterMark: 0 },
      );
      const { client, fetch } = responses(new Response(body, { status: 400 }));
      try {
        const pending = client.detailUrn(urn, caller.signal, { verifiedArticle: true });
        await Promise.race([reading.promise, pending]);
        if (source === 'caller') {
          caller.abort();
          await expect(pending).rejects.toBe(caller.signal.reason);
        } else {
          budget.abort();
          await expect(pending).rejects.toMatchObject({ data: { reason: 'upstream_rejected' } });
        }
        expect(fetch).toHaveBeenCalledOnce();
        expect(cancel).toHaveBeenCalledOnce();
      } finally {
        stub.mockRestore();
      }
    },
  );

  it('rejects the blank 404 envelope outside a verified article read', async () => {
    const reject = () => Response.json({ message: '', code: null }, { status: 404 });
    const { client } = responses(reject(), reject());
    await expect(client.detailUrn(urn, signal)).rejects.toMatchObject({
      data: { reason: 'upstream_rejected' },
    });
    await expect(
      client.detailCoordinates(
        {
          codiceRedazionale: '000G0001',
          dataGU: '2000-01-05',
          idArticolo: 1,
          sottoArticolo: 1,
          sottoArticolo1: 0,
          dataVigenza: '2024-01-01',
        },
        signal,
      ),
    ).rejects.toMatchObject({ data: { reason: 'upstream_rejected' } });
  });

  it('retries a reset once, refuses URN calls during cooldown, and allows one paced probe', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00Z'));
    const reset = Object.assign(new Error('socket detail'), { code: 'ECONNRESET' });
    const act = { titolo: 'Atto', articoloHtml: '<p>Testo.</p>' };
    const releaseProbe = Promise.withResolvers<Response>();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new TypeError('network', { cause: reset }))
      .mockRejectedValueOnce(reset)
      .mockResolvedValueOnce(Response.json([]))
      .mockImplementationOnce(() => releaseProbe.promise)
      .mockResolvedValueOnce(Response.json({ data: { atto: act } }));
    const client = new NormattivaClient({ fetch, minStartGapMs: 2500, urnCooldownMs: 180_000 });
    const first = client.detailUrn(urn, signal);
    await vi.advanceTimersByTimeAsync(2499);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(first).resolves.toEqual({ status: 'upstream_refused', retryAfterSeconds: 180 });
    await expect(client.detailUrn(urn, signal)).resolves.toEqual({
      status: 'upstream_refused',
      retryAfterSeconds: 180,
    });
    const collections = client.collections(signal);
    await vi.advanceTimersByTimeAsync(2500);
    await expect(collections).resolves.toEqual([]);
    await vi.advanceTimersByTimeAsync(177_500);
    const probe = client.detailUrn(urn, signal);
    await vi.advanceTimersByTimeAsync(0);
    await expect(client.detailUrn(urn, signal)).resolves.toEqual({
      status: 'upstream_refused',
      retryAfterSeconds: 1,
    });
    expect(fetch).toHaveBeenCalledTimes(4);
    releaseProbe.resolve(Response.json({ data: { atto: act } }));
    await expect(probe).resolves.toEqual({ status: 'found', act });
    const recovered = client.detailUrn(urn, signal);
    await vi.advanceTimersByTimeAsync(2500);
    await expect(recovered).resolves.toEqual({ status: 'found', act });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('cancels pending body consumption and queued reads without retries', async () => {
    const bodyStarted = Promise.withResolvers<void>();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull() {
        bodyStarted.resolve();
      },
      cancel,
    });
    const { client, fetch } = responses(new Response(body));
    const active = new AbortController();
    const queued = new AbortController();
    const activeCall = client.collections(active.signal);
    await bodyStarted.promise;
    const queuedCall = client.collections(queued.signal);
    const queuedError = expect(queuedCall).rejects.toThrow('queued cancellation');
    queued.abort(new DOMException('queued cancellation', 'AbortError'));
    await queuedError;
    const activeError = expect(activeCall).rejects.toThrow('active cancellation');
    active.abort(new DOMException('active cancellation', 'AbortError'));
    await activeError;
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe('Normattiva export protocol', () => {
  it('submits AKN current text once and validates the plain UUID', async () => {
    const { client, fetch } = responses(new Response(` ${token}\n`, { status: 202 }));
    await expect(client.submitExport(filters, signal)).resolves.toEqual({
      status: 'submitted',
      token,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${origin}${prefix}/ricerca-asincrona/nuova-ricerca`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          formato: 'AKN',
          tipoRicerca: 'A',
          richiestaExport: 'V',
          parametriRicerca: { ...filters, limitaAnniVigenza: false },
        }),
      }),
    );
  });

  it('does not retry submit after a transient gateway failure', async () => {
    const { client, fetch } = responses(new Response(null, { status: 502 }));
    await expect(client.submitExport(filters, signal)).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable', retryable: true },
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([503, 529])('returns a busy state with Retry-After for HTTP %i', async (status) => {
    const { client, fetch } = responses(
      new Response(null, { status, headers: { 'Retry-After': '12' } }),
    );
    await expect(client.exportStatus(token, signal)).resolves.toEqual({
      status: 'busy',
      retryAfterSeconds: 12,
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([0, 1, 2, 6])(
    'keeps status %i pending and preserves a zero completion percentage',
    async (stato) => {
      const { client } = responses(Response.json({ stato, percentuale: 0 }, { status: 202 }));
      await expect(client.exportStatus(token, signal)).resolves.toEqual({
        status: 'pending',
        state: stato,
        percent: 0,
      });
    },
  );

  it('preserves busy, failed, invalid, and expired status boundaries', async () => {
    const { client, fetch } = responses(
      Response.json({ stato: 5 }),
      Response.json({ stato: 4, descrizioneErrore: '/tmp/internal-secret.xml' }),
      Response.json({ stato: 3 }),
      Response.json({ stato: 7 }),
      Response.json({ stato: 1, percentuale: 101 }),
      Response.json({ code: 1204 }, { status: 404 }),
    );
    await expect(client.exportStatus(token, signal)).resolves.toEqual({ status: 'busy' });
    const failed = client.exportStatus(token, signal);
    await expect(failed).rejects.toMatchObject({
      data: { reason: 'export_failed', retryable: false },
    });
    await expect(failed).rejects.not.toHaveProperty('data.upstream_description');
    for (let index = 0; index < 3; index++) {
      await expect(client.exportStatus(token, signal)).rejects.toMatchObject({
        data: { reason: 'unexpected_upstream_response' },
      });
    }
    await expect(client.exportStatus(token, signal)).rejects.toMatchObject({
      data: { reason: 'expired_export_job' },
    });
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('requires a ready redirect to identify the exact download token', async () => {
    const { client, fetch } = responses(
      new Response(null, { status: 303, headers: { 'x-ipzs-location': download } }),
      new Response(null, {
        status: 303,
        headers: {
          'x-ipzs-location': download.replace(token, '00000000-0000-4000-8000-000000000002'),
        },
      }),
    );
    await expect(client.exportStatus(token, signal)).resolves.toEqual({ status: 'ready' });
    await expect(client.exportStatus(token, signal)).rejects.toMatchObject({
      data: { reason: 'unsafe_export' },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('follows the approved same-origin download once and checks ZIP magic independently of MIME type', async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]);
    const { client, fetch } = responses(
      new Response(null, { status: 302, headers: { Location: file } }),
      new Response(zip, { headers: { 'Content-Type': 'application/octet-stream' } }),
      new Response('not ZIP', { headers: { 'Content-Type': 'application/zip' } }),
    );
    await expect(client.downloadZip(token, signal)).resolves.toEqual(zip);
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.redirect])).toEqual([
      [`${origin}${download}`, 'manual'],
      [`${origin}${file}`, 'manual'],
    ]);
    await expect(client.downloadZip(token, signal)).rejects.toMatchObject({
      data: { reason: 'unsafe_export' },
    });
  });

  it.each([
    `https://example.org${file}`,
    `http://api.normattiva.it${file}`,
    `https://api.normattiva.it:444${file}`,
    `https://user@api.normattiva.it${file}`,
    `${file}#fragment`,
    `${file}%2fextra`,
    '/unapproved/download',
  ])('rejects a download location outside the approved URL shape %s', async (location) => {
    const { client, fetch } = responses(
      new Response(null, { status: 302, headers: { Location: location } }),
    );
    await expect(client.downloadZip(token, signal)).rejects.toMatchObject({
      data: { reason: 'unsafe_export' },
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('rejects another redirect from the file route', async () => {
    const { client, fetch } = responses(
      new Response(null, { status: 302, headers: { Location: file } }),
      new Response(null, { status: 302, headers: { Location: file } }),
    );
    await expect(client.downloadZip(token, signal)).rejects.toMatchObject({
      data: { reason: 'unsafe_export' },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('confirms once by token and treats a definitive no-content response as failed', async () => {
    const { client, fetch } = responses(new Response(null, { status: 204 }));
    await expect(client.confirmExport(token, signal)).rejects.toMatchObject({
      data: { reason: 'export_failed', retryable: false },
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${origin}${prefix}/ricerca-asincrona/conferma-ricerca`,
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ token }) }),
    );
  });
});

describe('Normattiva read retries', () => {
  it('honors the rate-limit delay and consumes a fresh response', async () => {
    vi.useFakeTimers();
    const { client, fetch } = responses(
      new Response(null, { status: 429, headers: { 'Retry-After': '3' } }),
      Response.json([]),
    );
    const call = client.collections(signal);
    await vi.advanceTimersByTimeAsync(2999);
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await expect(call).resolves.toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('retries the complete exchange when a response body loses its connection', async () => {
    vi.useFakeTimers();
    const interrupted = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('['));
        },
        pull(controller) {
          controller.error(new TypeError('body interrupted'));
        },
      }),
    );
    const collection = { nomeCollezione: 'Esempio', formatoCollezione: 'AKN' };
    const { client, fetch } = responses(interrupted, Response.json([collection]));
    const call = client.collections(signal);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(call).resolves.toEqual([collection]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('surfaces a safe retry deadline when the read is still rate-limited after one retry', async () => {
    vi.useFakeTimers();
    const { client, fetch } = responses(
      new Response(null, { status: 429, headers: { 'Retry-After': '1' } }),
      new Response(null, { status: 429, headers: { 'Retry-After': '4' } }),
    );
    const assertion = expect(client.collections(signal)).rejects.toMatchObject({
      data: { reason: 'upstream_rate_limited', retry_after_seconds: 4, retryable: true },
    });
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('returns change-window overflow for the provider code or the exact feed cap', async () => {
    const capped = { listaAtti: [], numeroAttiTrovati: 7000 };
    const belowCap = { listaAtti: [], numeroAttiTrovati: 6999 };
    const { client, fetch } = responses(
      Response.json({ code: '1502' }, { status: 422 }),
      Response.json(capped),
      Response.json(belowCap),
    );
    const window = {
      dataInizioAggiornamento: '2024-03-31T00:00:00+01:00',
      dataFineAggiornamento: '2024-03-31T23:59:59+02:00',
    };
    await expect(client.changes(window, signal)).resolves.toEqual({ overflow: true });
    await expect(client.changes(window, signal)).resolves.toEqual({ overflow: true });
    await expect(client.changes(window, signal)).resolves.toEqual(belowCap);
    expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(window));
  });
});
