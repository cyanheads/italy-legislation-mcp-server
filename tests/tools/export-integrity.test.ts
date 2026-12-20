/**
 * @fileoverview Current-export identity and completed continuation integrity over MCP.
 * @module tests/tools/export-integrity.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getActTool } from '@/mcp-server/tools/definitions/get-act.tool.js';
import { getProvisionTool } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { listVersionsTool } from '@/mcp-server/tools/definitions/list-versions.tool.js';
import {
  cacheCurrentExport,
  getValidatedExport,
  observeChange,
  readFreshExport,
} from '@/services/normattiva/current-export-cache.js';
import { reclaimableExportJob } from '@/services/normattiva/export-admission.js';
import { readExportArchive } from '@/services/normattiva/export-archive.js';
import {
  advance,
  download,
  fetch,
  providerToken,
  type Result,
  responses,
  text,
} from '../helpers/export-upstream.js';
import { readFixture } from '../helpers/fixtures.js';
import { exportZip } from './export-fixture.js';

const act = { codice_redazionale: '000G0001', data_gu: '2000-01-05' };
const today = '2024-07-13';

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2024-07-12T22:30:00Z'));
  vi.stubGlobal('fetch', fetch);
});

beforeEach(() => {
  fetch.mockClear();
  observeChange(act, today);
});

afterEach(() => {
  expect(responses.splice(0)).toEqual([]);
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function ready(result: Result) {
  expect(result.isError).not.toBe(true);
  expect(JSON.parse(text(result))).toEqual(result.structuredContent);
  expect(result.structuredContent).toMatchObject({ status: 'ready', act });
}

function error(result: Result, code: number, reason: string, recovery: string) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, data: { reason, recovery: { hint: expect.stringContaining(recovery) } } },
  });
  expect(text(result)).toContain(recovery);
}

function pendingToken(result: Result): string {
  expect(result.isError).not.toBe(true);
  const payload = result.structuredContent;
  expect(JSON.parse(text(result))).toEqual(payload);
  expect(payload).toMatchObject({ status: 'pending' });
  const token =
    payload && typeof payload === 'object' && 'job_token' in payload
      ? payload.job_token
      : undefined;
  if (typeof token !== 'string') throw new Error('Expected pending export token');
  return token;
}

/** Hold one request until the transport aborts it, exposing the actual upstream signal. */
function stallNextRead() {
  const started = Promise.withResolvers<AbortSignal>();
  fetch.mockImplementationOnce(async (_url, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error('Expected an upstream cancellation signal');
    started.resolve(signal);
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  return started.promise;
}

function queueStart(retryAfterSeconds = 0) {
  responses.push(
    Response.json({
      numeroAttiTrovati: 1,
      listaAtti: [
        {
          codiceRedazionale: act.codice_redazionale,
          dataGU: act.data_gu,
          denominazioneAtto: 'LEGGE',
          descrizioneAtto: 'LEGGE 1 gennaio 2000, n. 1',
          dataEmanazione: '2000-01-01',
        },
      ],
    }),
    new Response(providerToken, { status: 202 }),
    Response.json(
      { stato: 6 },
      { status: 202, headers: { 'Retry-After': String(retryAfterSeconds) } },
    ),
  );
}

function queueDownload(zip: Uint8Array<ArrayBuffer>) {
  responses.push(
    new Response(null, {
      status: 303,
      headers: { 'x-ipzs-location': download },
    }),
    new Response(zip),
  );
}

it.each([
  ['042U0262', '1942-04-04', '1944-11-10', '2026-11-19', '2026-11-18'],
  ['030U1398', '1930-10-26', '1931-07-01', '2026-10-31', '2026-10-22'],
])(
  'reads the work-only consolidation date in the export for %s',
  async (code, gu, original, consolidation, latestEvent) => {
    const zip = (extraction: string) =>
      exportZip(`${gu}_${code}_VIGENZA_${extraction}_V0.xml`, (xml) =>
        xml
          .replace(
            '/2000/01/05/000G0001/CONSOLIDATED/20240101',
            `/${gu.replaceAll('-', '/')}/${code}/CONSOLIDATED/${consolidation.replaceAll('-', '')}`,
          )
          .replace(
            '<FRBRExpression><FRBRdate date="2024-01-01"/>',
            `<FRBRExpression><FRBRdate date="${original}"/>`,
          )
          .replace('<publication date="2000-01-05"', `<publication date="${gu}"`)
          .replace('eId="later" date="2024-01-01"', `eId="later" date="${latestEvent}"`),
      );
    const coordinates = { codice_redazionale: code, data_gu: gu };
    const signal = new AbortController().signal;
    const extraction = '2026-12-03';
    await expect(
      advance(readExportArchive(zip(extraction), coordinates, extraction, signal)),
    ).resolves.toMatchObject({
      extracted_on: extraction,
      document: {
        identity: coordinates,
        expression_date: consolidation,
        versions: [{ event_id: 'first' }, { event_id: 'later', valid_from: latestEvent }],
      },
    });
    await expect(
      advance(readExportArchive(zip(latestEvent), coordinates, extraction, signal)),
    ).rejects.toMatchObject({
      data: { reason: 'unsafe_export' },
    });
  },
);

it('preserves Retry-After without polling at zero and accepts an explicit 45-second resume', async () => {
  queueStart(26);
  const pending = await advance(runToolContract(getActTool, { act, wait_seconds: 0 }));
  const token = pendingToken(pending);
  expect(pending.structuredContent).toMatchObject({ retry_after_seconds: 26 });
  expect(fetch).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(26_000);
  queueDownload(exportZip());
  ready(await advance(runToolContract(listVersionsTool, { job_token: token, wait_seconds: 45 })));
  expect((await runToolContract(listVersionsTool, { act, wait_seconds: 46 })).isError).toBe(true);
});

it.each([getActTool, listVersionsTool])(
  '$name stops an in-flight poll at the default cutoff and resumes the same job',
  async (tool) => {
    // The request pacer starts the third status read at 12.5 s, inside its 20 s HTTP timeout.
    using _timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
    queueStart();
    for (let i = 0; i < 2; i++) {
      responses.push(Response.json({ stato: 6 }, { status: 202, headers: { 'Retry-After': '0' } }));
    }
    const call = runToolContract(tool, { act });
    await vi.advanceTimersByTimeAsync(11_000);
    expect(fetch).toHaveBeenCalledTimes(5);
    const started = stallNextRead();
    await vi.advanceTimersByTimeAsync(18_999);
    const signal = await started;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    const token = pendingToken(await call);
    queueDownload(exportZip());
    ready(await advance(runToolContract(getActTool, { job_token: token })));
  },
);

it('returns the provider delay when the first poll falls exactly at the cutoff', async () => {
  queueStart(25);
  const pending = await advance(runToolContract(getActTool, { act }));
  const token = pendingToken(pending);
  expect(pending.structuredContent).toMatchObject({ retry_after_seconds: 25 });
  expect(fetch).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(25_000);
  queueDownload(exportZip());
  ready(await advance(runToolContract(listVersionsTool, { job_token: token })));
});

it('propagates caller cancellation during a poll and leaves the continuation usable', async () => {
  queueStart();
  const token = pendingToken(await advance(runToolContract(getActTool, { act, wait_seconds: 0 })));
  const caller = new AbortController();
  const started = stallNextRead();
  const call = runToolContract(
    listVersionsTool,
    { job_token: token },
    { context: { signal: caller.signal } },
  );
  const signal = await advance(started);
  caller.abort(new DOMException('Export canceled.', 'AbortError'));
  const canceled = await call;
  expect(signal.aborted).toBe(true);
  expect(canceled.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
  expect(text(canceled)).toContain('Export canceled.');
  queueDownload(exportZip());
  ready(await advance(runToolContract(getActTool, { job_token: token })));
});

it('counts setup time against an explicit wait but still confirms the job', async () => {
  queueStart();
  const token = pendingToken(
    await advance(runToolContract(listVersionsTool, { act, wait_seconds: 4 })),
  );
  expect(fetch).toHaveBeenCalledTimes(3);
  queueDownload(exportZip());
  ready(await advance(runToolContract(getActTool, { job_token: token })));
});

it('shares the original cutoff when a stale download requires a replacement', async () => {
  queueStart();
  queueDownload(exportZip('2000-01-05_000G0001_VIGENZA_2024-07-12_V0.xml'));
  responses.push(
    new Response(providerToken, { status: 202 }),
    Response.json({ stato: 6 }, { status: 202, headers: { 'Retry-After': '0' } }),
  );
  const [result] = await Promise.all([
    runToolContract(getActTool, { act, wait_seconds: 11 }),
    vi.advanceTimersByTimeAsync(20_000),
  ]);
  const token = pendingToken(result);
  expect(fetch).toHaveBeenCalledTimes(7);
  queueDownload(exportZip());
  ready(await advance(runToolContract(listVersionsTool, { job_token: token })));
});

it('keeps consolidation and lifecycle dates distinct on both export tools', async () => {
  queueStart();
  queueDownload(
    exportZip(undefined, (xml) =>
      xml
        .replace(
          '<FRBRExpression><FRBRdate date="2024-01-01"/>',
          '<FRBRExpression><FRBRdate date="2000-01-05"/>',
        )
        .replace('eId="later" date="2024-01-01"', 'eId="later" date="2023-12-31"'),
    ),
  );
  const token = pendingToken(await advance(runToolContract(getActTool, { act, wait_seconds: 0 })));
  const versions = await advance(runToolContract(listVersionsTool, { job_token: token, limit: 1 }));
  ready(versions);
  expect(versions.structuredContent).toMatchObject({
    expression_date: '2024-01-01',
    versions: [{ valid_from: '2023-12-31' }],
  });
  const outline = await runToolContract(getActTool, { job_token: token });
  ready(outline);
  expect(outline.structuredContent).toMatchObject({ expression_date: '2024-01-01' });
});

it('retains unsafe-export recovery when the work ELI date follows extraction', async () => {
  queueStart();
  queueDownload(
    exportZip(undefined, (xml) => xml.replace('/CONSOLIDATED/20240101', '/CONSOLIDATED/20240714')),
  );
  const result = await advance(runToolContract(getActTool, { act }));
  error(
    result,
    JsonRpcErrorCode.SerializationError,
    'unsafe_export',
    'Read the required articles with italylaw_get_provision',
  );
});

it('expands a cut outline path on a resumed export and preserves complete text', async () => {
  queueStart();
  queueDownload(exportZip());
  const token = pendingToken(await advance(runToolContract(getActTool, { act, wait_seconds: 0 })));
  const shallow = await advance(runToolContract(getActTool, { job_token: token, depth: 1 }));
  ready(shallow);
  expect(shallow.structuredContent).toMatchObject({
    outline: [
      {
        kind: 'title',
        path: 'Titolo I',
        first_article: 'Art. 1',
        last_article: 'Art. 1',
        children_omitted: 1,
      },
      { kind: 'annex', path: 'Allegato 1', children_omitted: 1 },
    ],
  });
  const rootOutline = getActTool.output.parse(shallow.structuredContent).outline;
  expect(rootOutline?.[0]).not.toHaveProperty('children');
  const part = rootOutline?.[0]?.path;
  expect(part).toBe('Titolo I');

  const expanded = await runToolContract(getActTool, {
    job_token: token,
    part,
    outline: true,
    depth: 2,
  });
  ready(expanded);
  expect(expanded.structuredContent).toMatchObject({
    outline: [
      {
        path: 'Titolo I',
        children: [
          {
            path: 'Titolo I / Capo I',
            first_article: 'Art. 1',
            last_article: 'Art. 1',
            children_omitted: 1,
          },
        ],
      },
    ],
  });
  const chapter = getActTool.output.parse(expanded.structuredContent).outline?.[0]?.children?.[0];
  expect(chapter).not.toHaveProperty('children');
  const leaf = await runToolContract(getActTool, {
    job_token: token,
    part: chapter?.path,
    outline: true,
    depth: 2,
  });
  ready(leaf);
  expect(getActTool.output.parse(leaf.structuredContent).outline?.[0]?.children).toEqual([
    { kind: 'article', label: 'Art. 1', heading: 'Regole', path: 'Titolo I / Capo I / Art. 1' },
  ]);

  const completeText = await runToolContract(getActTool, {
    job_token: token,
    part: chapter?.path,
    depth: 1,
  });
  ready(completeText);
  expect(getActTool.output.parse(completeText.structuredContent).part).toEqual({
    path: 'Titolo I / Capo I',
    label: 'Capo I',
    text_markdown:
      'Capo I\n\nArt. 1 Regole\n\n01. Testo ((**nuovo**)) con [fonte](<https://www.normattiva.it/fonte>).',
  });
});

describe('AKN reference links', () => {
  const aknRefs =
    '<ref href="/akn/it/act/costituzione/stato/1947-12-27/const/!main#art_9">articolo 9 della Costituzione</ref>, <ref href="/akn/it/act/direttivaUe/eu/2024/2853/!main">direttiva (UE) 2024/2853</ref>, <ref href="/akn/it/act/regolamento//2022/2065/!main#art_6-par3">regolamento (UE) 2022/2065</ref> e <ref href="/akn/it/act/direttivaUe/eu/2021/23/!main">(UE) 2021/23</ref>';
  const aknText =
    '[articolo 9 della Costituzione](<https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art9>), [direttiva (UE) 2024/2853](<https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32024L2853>), [regolamento (UE) 2022/2065](<https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32022R2065>) e (UE) 2021/23';

  it('renders them in an italylaw_get_act part as resolver links or plain labels', async () => {
    queueStart();
    queueDownload(
      exportZip(undefined, (xml) => xml.replace('<ref href="/fonte">fonte</ref>', aknRefs)),
    );
    const result = await advance(
      runToolContract(getActTool, { act, part: 'Titolo I / Capo I / Art. 1' }),
    );
    ready(result);
    expect(getActTool.output.parse(result.structuredContent).part?.text_markdown).toBe(
      `Art. 1 Regole\n\n01. Testo ((**nuovo**)) con ${aknText}.`,
    );
    expect(text(result)).not.toContain('/akn/');
  });

  it('renders the same links in an italylaw_get_provision current_export fallback', async () => {
    const archive = await advance(
      readExportArchive(
        exportZip(undefined, (xml) =>
          xml.replace(
            /<paragraph><num>01\.<\/num>.*?<\/paragraph>/,
            `<paragraph><num>100.</num><content><p>Testo con ${aknRefs}.</p></content></paragraph><paragraph><num>101.</num><content><p>Seguito.</p></content></paragraph>`,
          ),
        ),
        act,
        today,
        new AbortController().signal,
      ),
    );
    cacheCurrentExport(act, archive, Date.now());
    const commi = Array.from(
      { length: 100 },
      (_, index) =>
        `<div class="art-comma-div-akn"><span class="comma-num-akn">${index + 1}.</span>Testo.</div>`,
    ).join('');
    responses.push(
      Response.json({
        numeroAttiTrovati: 1,
        listaAtti: [
          {
            codiceRedazionale: act.codice_redazionale,
            dataGU: act.data_gu,
            denominazioneAtto: 'LEGGE',
            descrizioneAtto: 'LEGGE 1 gennaio 2000, n. 1',
            dataEmanazione: '2000-01-01',
          },
        ],
      }),
      Response.json({
        data: {
          atto: {
            titolo: 'Testo',
            articoloHtml: `<h2 class="article-num-akn">Art. 1</h2>${commi}`,
            codiceRedazionale: act.codice_redazionale,
            dataGU: act.data_gu,
            articoloDataInizioVigenza: '20240101',
            articoloDataFineVigenza: '99999999',
          },
        },
      }),
    );
    const result = await advance(
      runToolContract(getProvisionTool, { act, provisions: ['art. 1, comma 100..101'] }),
    );
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(text(result))).toEqual(result.structuredContent);
    expect(result.structuredContent).toMatchObject({
      results: [
        {
          status: 'found',
          text_source: 'current_export',
          text_markdown: `100. Testo con ${aknText}.\n\n101. Seguito.`,
        },
      ],
    });
    expect(text(result)).not.toContain('/akn/');
  });
});

it.each([0, -1, 1.5])('rejects invalid outline depth %s at the tool boundary', async (depth) => {
  const result = await runToolContract(getActTool, { act, depth });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_arguments' } },
  });
  expect(text(result)).toContain('depth');
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['italylaw_get_act', getActTool],
  ['italylaw_list_versions', listVersionsTool],
])(
  'rejects an explicitly original expression under a V filename on %s',
  async (_name, targetTool) => {
    queueStart();
    queueDownload(
      exportZip(undefined, (xml) =>
        xml.replace(
          '</FRBRExpression>',
          '<FRBRalias name="eli" value="/eli/id/2000/01/05/000G0001/ORIGINAL"/></FRBRExpression>',
        ),
      ),
    );
    const result = await advance(runToolContract(targetTool, { act }));
    error(
      result,
      JsonRpcErrorCode.SerializationError,
      'export_identity_mismatch',
      'original: true',
    );
    expect(text(result)).toContain('italylaw_get_provision');
    expect(text(result)).toContain('official Normattiva act link');
    expect(text(result)).not.toContain('italylaw_lookup_citation');
  },
);

it('accepts work-only /ORIGINAL ELI aliases in captured live V exports for unamended acts', async () => {
  const xml26G00244 = readFixture('normattiva-26G00244.xml');
  const xml26G00231 = readFixture('normattiva-26G00231.xml');
  const act244 = { codice_redazionale: '26G00244', data_gu: '2026-11-30' };
  const act231 = { codice_redazionale: '26G00231', data_gu: '2026-11-21' };
  const signal = new AbortController().signal;

  const archive244 = await advance(
    readExportArchive(
      exportZip(
        'DECRETO-LEGGE_20261130_220/2026-11-30_26G00244_VIGENZA_2026-12-06_V0.xml',
        () => xml26G00244,
      ),
      act244,
      '2026-12-06',
      signal,
    ),
  );
  expect(archive244.document.identity).toMatchObject({
    ...act244,
    eli: 'https://www.normattiva.it/eli/id/2026/11/30/26G00244/ORIGINAL',
  });
  expect(archive244.document.expression_mode).toBeUndefined();
  expect(archive244.document.expression_date).toBe('2026-12-01');

  const archive231 = await advance(
    readExportArchive(
      exportZip(
        'DECRETO_LEGISLATIVO_20261106_211/2026-11-21_26G00231_VIGENZA_2026-12-06_V0.xml',
        () => xml26G00231,
      ),
      act231,
      '2026-12-06',
      signal,
    ),
  );
  expect(archive231.document.identity).toMatchObject({
    ...act231,
    eli: 'https://www.normattiva.it/eli/id/2026/11/21/26G00231/ORIGINAL',
  });
  expect(archive231.document.expression_mode).toBeUndefined();
  expect(archive231.document.expression_date).toBe('2026-12-06');
  expect(archive231.document.versions).toHaveLength(1);
  expect(archive231.document.versions[0]?.sources[0]?.urn).toBe(
    'urn:nir:stato:decreto.legislativo:2026-11-06;211',
  );
});

it('accepts an unamended V expression dated to the original publication', async () => {
  queueStart();
  queueDownload(
    exportZip(undefined, (xml) =>
      xml
        .replace('/CONSOLIDATED/20240101', '/CONSOLIDATED/20000105')
        .replace('date="2024-01-01"', 'date="2000-01-05"')
        .replace(/<eventRef eId="later"[^>]+\/>/, ''),
    ),
  );
  const context = { tenantId: 'eviction-reader' };
  const pending = await advance(runToolContract(getActTool, { act, wait_seconds: 0 }, { context }));
  expect(JSON.parse(text(pending))).toEqual(pending.structuredContent);
  const payload = pending.structuredContent;
  const token =
    typeof payload === 'object' && payload !== null && 'job_token' in payload
      ? payload.job_token
      : undefined;
  if (typeof token !== 'string') throw new Error('Expected pending export token');
  const finished = await advance(
    runToolContract(listVersionsTool, { job_token: token }, { context }),
  );
  ready(finished);
  expect(finished.structuredContent).toMatchObject({
    expression_date: '2000-01-05',
    total: 1,
    versions: [{ number: 0 }],
  });
  ready(await runToolContract(getActTool, { job_token: token }, { context }));
  const archive = await advance(
    readExportArchive(exportZip(), act, today, new AbortController().signal),
  );
  for (let index = 0; index < 48; index++) {
    cacheCurrentExport({ ...act, codice_redazionale: `EX${index}` }, archive, Date.now());
  }
  expect(readFreshExport(act, today)).toBeUndefined();
  const before = fetch.mock.calls.length;
  const evicted = await advance(
    runToolContract(getActTool, { job_token: token, wait_seconds: 0 }, { context }),
  );
  error(evicted, JsonRpcErrorCode.NotFound, 'expired_export_job', 'Restart italylaw_get_act');
  expect(fetch).toHaveBeenCalledTimes(before);

  queueStart();
  const restart = await advance(runToolContract(getActTool, { act, wait_seconds: 0 }, { context }));
  expect(JSON.parse(text(restart))).toEqual(restart.structuredContent);
  expect(restart.structuredContent).toMatchObject({
    status: 'pending',
    job_token: expect.any(String),
  });
  expect(restart.structuredContent).not.toMatchObject({ job_token: token });
});

it('reclaims a pending idle record under capacity pressure and leaves active operations alone', () => {
  const active = { active: true, validating: 0, state: { phase: 'ready' } };
  const validating = { active: false, validating: 1, state: { phase: 'ready' } };
  const oldestIdle = { active: false, validating: 0, state: { phase: 'poll' } };
  const newestIdle = { active: false, validating: 0, state: { phase: 'download' } };
  expect(reclaimableExportJob([active, validating, oldestIdle, newestIdle])).toBe(oldestIdle);
  expect(reclaimableExportJob([active, validating])).toBeUndefined();
});

it('keeps anonymous continuations bearer-only and coalesces authenticated calls by tenant', async () => {
  const start = { act, wait_seconds: 0 };
  const anonymous = { tenantId: 'default' };
  queueStart();
  const first = pendingToken(
    await advance(runToolContract(getActTool, start, { context: anonymous })),
  );
  queueStart();
  const second = pendingToken(
    await advance(runToolContract(listVersionsTool, start, { context: anonymous })),
  );
  expect(second).not.toBe(first);
  expect(
    pendingToken(
      await runToolContract(
        listVersionsTool,
        { job_token: first, wait_seconds: 0 },
        { context: anonymous },
      ),
    ),
  ).toBe(first);

  const auth = { clientId: 'app', sub: 'reader', scopes: [], tenantId: 'tenant-a' };
  const tenant = { tenantId: 'tenant-a', auth };
  queueStart();
  const original = pendingToken(
    await advance(runToolContract(getActTool, start, { context: tenant })),
  );
  queueStart();
  responses.splice(-2);
  expect(
    pendingToken(await advance(runToolContract(listVersionsTool, start, { context: tenant }))),
  ).toBe(original);
  const wrong = await runToolContract(
    getActTool,
    { job_token: original, wait_seconds: 0 },
    {
      context: { tenantId: 'tenant-a', auth: { ...auth, tenantId: 'tenant-b' } },
    },
  );
  error(wrong, JsonRpcErrorCode.NotFound, 'expired_export_job', 'Restart italylaw_get_act');
});

it('lets a live cache waiter revalidate after the request owning the first check is canceled', async () => {
  const archive = await advance(
    readExportArchive(exportZip(), act, today, new AbortController().signal),
  );
  cacheCurrentExport(act, archive, Date.now() - 600_001);
  const started = stallNextRead();
  const leader = new AbortController();
  const first = getValidatedExport(act, today, leader.signal);
  const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
  const signal = await advance(started);
  const waiting = getValidatedExport(act, today, new AbortController().signal);
  responses.push(Response.json({ listaAtti: [], numeroAttiTrovati: 0 }));
  leader.abort();
  await rejected;
  expect(signal.aborted).toBe(true);
  expect(await advance(waiting)).toMatchObject({
    document: { identity: act },
    extracted_on: today,
  });
});

describe('unamended originals not yet in force', () => {
  // Captured V export of D.Lgs. 18 novembre 2026, n. 227: published 2026-12-07, in force 2026-12-22.
  const act245 = { codice_redazionale: '26G00245', data_gu: '2026-12-07' };
  const xml245 = readFixture('normattiva-26G00245.xml');
  const zip245 = (extraction: string, edit: (xml: string) => string = (xml) => xml) =>
    exportZip(
      `DECRETO LEGISLATIVO_20261118_227/2026-12-07_26G00245_VIGENZA_${extraction}_V0.xml`,
      () => edit(xml245),
    );
  const read245 = (extraction: string, romeDay = extraction, edit?: (xml: string) => string) =>
    advance(
      readExportArchive(zip245(extraction, edit), act245, romeDay, new AbortController().signal),
    );

  beforeEach(() => {
    observeChange(act245, '2099-12-31');
  });

  it.each(['2026-12-11', '2026-12-21', '2026-12-22', '2026-12-23'])(
    'reads the export extracted on %s with its entry-into-force expression date',
    async (extraction) => {
      const archive = await read245(extraction);
      expect(archive).toMatchObject({
        extracted_on: extraction,
        document: {
          identity: {
            ...act245,
            eli: 'https://www.normattiva.it/eli/id/2026/12/07/26G00245/ORIGINAL',
          },
          expression_date: '2026-12-22',
          unamended_original: true,
          versions: [{ number: 0, event_id: 'eventRef_0', valid_from: '2026-12-07' }],
        },
      });
      expect(archive.document).not.toHaveProperty('expression_mode');
    },
  );

  it('still rejects an extraction day after today in Rome', async () => {
    await expect(read245('2026-12-12', '2026-12-11')).rejects.toMatchObject({
      data: { reason: 'unsafe_export' },
    });
  });

  it.each([
    [
      'a second lifecycle event',
      'unsafe_export',
      (xml: string) =>
        xml
          .replace(
            '<eventRef date="2026-12-07" eId="eventRef_0" source="ro1"/>',
            '<eventRef date="2026-12-07" eId="eventRef_0" source="ro1"/><eventRef date="2026-12-09" eId="eventRef_1" source="rp1"/>',
          )
          .replace(
            '</references>',
            '<passiveRef eId="rp1" href="/akn/it/act/legge/stato/2026-11-27/228/!main"/></references>',
          ),
    ],
    [
      'its only lifecycle event dated after publication',
      'unsafe_export',
      (xml: string) => xml.replace('<eventRef date="2026-12-07"', '<eventRef date="2026-12-08"'),
    ],
    [
      'an expression ELI alias',
      'unsafe_export',
      (xml: string) =>
        xml.replace(
          '</FRBRExpression>',
          '<FRBRalias name="eli" value="eli/id/2026/12/07/26G00245/CONSOLIDATED"/></FRBRExpression>',
        ),
    ],
    [
      'a consolidated work ELI',
      'unsafe_export',
      (xml: string) =>
        xml.replace(
          '<FRBRalias name="eli" value="eli/id/2026/12/07/26G00245/ORIGINAL"/>',
          '<FRBRalias name="eli" value="eli/id/2026/12/07/26G00245/CONSOLIDATED"/>',
        ),
    ],
    [
      'an expression-level /ORIGINAL ELI',
      'export_identity_mismatch',
      (xml: string) =>
        xml.replace(
          '</FRBRExpression>',
          '<FRBRalias name="eli" value="eli/id/2026/12/07/26G00245/ORIGINAL"/></FRBRExpression>',
        ),
    ],
  ])('rejects a future expression date with %s', async (_shape, reason, edit) => {
    expect(edit(xml245)).not.toBe(xml245);
    await expect(read245('2026-12-11', '2026-12-11', edit)).rejects.toMatchObject({
      data: { reason },
    });
  });

  it('withholds a scheduled expression from current-text reads but reuses it for the export tools', async () => {
    const extractedBeforeEntry = { ...(await read245('2026-12-22')), extracted_on: '2026-12-11' };
    cacheCurrentExport(act245, extractedBeforeEntry, Date.now());
    expect(readFreshExport(act245, '2026-12-11')).toBeUndefined();
    expect(
      await getValidatedExport(act245, '2026-12-11', new AbortController().signal),
    ).toMatchObject({ extracted_on: '2026-12-11', document: { expression_date: '2026-12-22' } });
  });
});

describe('export XML size limit', () => {
  const limit = 32 * 1024 * 1024;
  const encoder = new TextEncoder();
  const older = { ...act, codice_redazionale: 'SZ000001' };
  const exact = { ...act, codice_redazionale: 'SZ000002' };
  const oversized = { ...act, codice_redazionale: 'SZ000003' };
  const paddedZip = (targetBytes: number) =>
    exportZip(
      undefined,
      (xml) =>
        xml.replace('</act>', `${' '.repeat(targetBytes - encoder.encode(xml).byteLength)}</act>`),
      { deflate: true },
    );

  afterEach(() => {
    for (const entry of [older, exact, oversized]) observeChange(entry, '2099-12-31');
  });

  it('accepts a 32 MiB XML entry and rejects 32 MiB + 1 as unsafe_export', async () => {
    const signal = new AbortController().signal;
    const archive = await advance(readExportArchive(paddedZip(limit), act, today, signal));
    expect(archive).toMatchObject({
      extracted_on: today,
      sizeBytes: limit,
      document: { identity: act },
    });

    const over = paddedZip(limit + 1);
    await expect(advance(readExportArchive(over, act, today, signal))).rejects.toMatchObject({
      data: { reason: 'unsafe_export', retryable: false },
    });

    const spoofed = over.slice();
    const view = new DataView(spoofed.buffer, spoofed.byteOffset, spoofed.byteLength);
    const cdOffset = view.getUint32(spoofed.byteLength - 6, true);
    view.setUint32(22, limit, true);
    view.setUint32(cdOffset + 24, limit, true);
    await expect(advance(readExportArchive(spoofed, act, today, signal))).rejects.toMatchObject({
      data: { reason: 'unsafe_export', retryable: false },
    });
  }, 30_000);

  it('retains a 32 MiB entry by evicting older entries and skips 32 MiB + 1 without evicting', async () => {
    const base = await advance(
      readExportArchive(exportZip(), act, today, new AbortController().signal),
    );
    const now = Date.now();
    cacheCurrentExport(older, { ...base, sizeBytes: 1024 }, now);
    expect(readFreshExport(older, today)).toBeDefined();

    cacheCurrentExport(exact, { ...base, sizeBytes: limit }, now);
    expect(readFreshExport(older, today)).toBeUndefined();
    expect(readFreshExport(exact, today)).toMatchObject({ sizeBytes: limit });

    cacheCurrentExport(oversized, { ...base, sizeBytes: limit + 1 }, now);
    expect(readFreshExport(oversized, today)).toBeUndefined();
    expect(readFreshExport(exact, today)).toMatchObject({ sizeBytes: limit });
  });
});

describe('code-annex exports, miss reasons, and version notices', () => {
  const advanceLong = async <T>(call: Promise<T>): Promise<T> => {
    const [result] = await Promise.all([call, vi.advanceTimersByTimeAsync(60_000)]);
    return result;
  };
  const searchRow = (
    codiceRedazionale: string,
    dataGU: string,
    denominazioneAtto: string,
    descrizioneAtto: string,
    dataEmanazione: string,
  ) =>
    Response.json({
      numeroAttiTrovati: 1,
      listaAtti: [
        {
          codiceRedazionale,
          dataGU,
          denominazioneAtto,
          descrizioneAtto,
          dataEmanazione,
        },
      ],
    });
  const emptySearch = () => Response.json({ numeroAttiTrovati: 0, listaAtti: [] });
  const buildCodeZip = (
    code: string,
    gu: string,
    enacted: string,
    attachments: string,
    extraction = today,
    extraXml?: (raw: string) => string,
  ) =>
    exportZip(`${gu}_${code}_VIGENZA_${extraction}_V0.xml`, (raw) => {
      let updated = raw
        .replace(
          '/2000/01/05/000G0001/CONSOLIDATED/20240101',
          `/${gu.replaceAll('-', '/')}/${code}/CONSOLIDATED/20240101`,
        )
        .replace('<FRBRdate date="2000-01-01"/>', `<FRBRdate date="${enacted}"/>`)
        .replace('<publication date="2000-01-05"/>', `<publication date="${gu}"/>`)
        .replace(
          /<body>.*<\/body>/s,
          '<body><article><num>Art. 1.</num><p>Decreto articolo 1.</p></article><article><num>Art. 2.</num><p>Decreto articolo 2.</p></article></body>',
        )
        .replace(/<attachments>.*<\/attachments>/s, `<attachments>${attachments}</attachments>`);
      if (extraXml) updated = extraXml(updated);
      return updated;
    });

  it('scopes get_act part to verified code annex, defaults from embedded article, and prevents printed-annex double-shift', async () => {
    const cp = { codice_redazionale: '030U1398', data_gu: '1930-10-26' };
    observeChange(cp, '2099-12-31');
    const cpZip = buildCodeZip(
      cp.codice_redazionale,
      cp.data_gu,
      '1930-10-19',
      '<attachment><doc name="Codice Penale-art. 1"><mainBody><p>Reati e pene.</p></mainBody></doc></attachment><attachment><doc name="Codice Penale-art. 575"><mainBody><p>Omicidio.</p></mainBody></doc></attachment><attachment><doc name="Codice Penale-art. 575 bis"><mainBody><p>Omicidio bis.</p></mainBody></doc></attachment>',
    );
    const cpArchive = await advance(
      readExportArchive(cpZip, cp, today, new AbortController().signal),
    );
    cacheCurrentExport(cp, cpArchive, Date.now());
    const cpRow = () =>
      searchRow(
        cp.codice_redazionale,
        cp.data_gu,
        'REGIO DECRETO',
        'REGIO DECRETO 19 ottobre 1930, n. 1398',
        '1930-10-19',
      );

    responses.push(cpRow());
    const cpArt1 = await advance(runToolContract(getActTool, { act: 'c.p.', part: 'art. 1' }));
    expect(cpArt1.structuredContent).toMatchObject({
      status: 'ready',
      part: {
        path: 'Codice Penale / Codice Penale-art. 1',
        text_markdown: expect.stringContaining('Reati e pene.'),
      },
    });
    expect(cpArt1.structuredContent).not.toHaveProperty('annex');
    expect(cpArt1.structuredContent).not.toHaveProperty('defaultPart');

    // Absent low number stays part_not_found instead of returning the decree's Art. 2.
    responses.push(cpRow());
    const cpArt2 = await advance(runToolContract(getActTool, { act: 'c.p.', part: 'art. 2' }));
    expect(cpArt2.structuredContent).toMatchObject({
      status: 'part_not_found',
      requested_part: 'art. 2',
    });
    expect(cpArt2.structuredContent).not.toHaveProperty('candidate_paths');
    expect(cpArt2.structuredContent).not.toHaveProperty('reason');

    // Exact path "Art. 1." still selects the approving decree's article.
    responses.push(cpRow());
    const decreeExact = await advance(
      runToolContract(getActTool, { act: 'c.p.', part: 'Art. 1.' }),
    );
    expect(decreeExact.structuredContent).toMatchObject({
      status: 'ready',
      part: { path: 'Art. 1.', text_markdown: expect.stringContaining('Decreto articolo 1.') },
    });

    // Embedded article defaults part and keeps outline: true.
    responses.push(cpRow());
    const embedded = await advance(
      runToolContract(getActTool, { act: 'art. 575, comma 1 c.p.', outline: true }),
    );
    expect(embedded.structuredContent).toMatchObject({
      status: 'ready',
      outline: [{ kind: 'article', path: 'Codice Penale / Codice Penale-art. 575' }],
    });

    // Embedded missing article tells the caller to drop the embedded article rather than only omitting part.
    responses.push(cpRow());
    const embeddedMissing = await advance(runToolContract(getActTool, { act: 'art. 999 c.p.' }));
    expect(embeddedMissing.structuredContent).toMatchObject({
      status: 'part_not_found',
      requested_part: 'art. 999',
      guidance: expect.stringContaining('without the embedded article'),
    });

    // Explicit part overrides embedded article inside the same code annex.
    responses.push(cpRow());
    const override = await advance(
      runToolContract(getActTool, { act: 'art. 575-bis c.p.', part: 'art. 1' }),
    );
    expect(override.structuredContent).toMatchObject({
      status: 'ready',
      part: { path: 'Codice Penale / Codice Penale-art. 1' },
    });

    // Bare enacting act R.D. 1398/1930 reads decree art. 1 and surfaces candidate_paths for art. 575.
    responses.push(cpRow());
    const rdArt1 = await advance(
      runToolContract(getActTool, { act: 'R.D. 1398/1930', part: 'art. 1' }),
    );
    expect(rdArt1.structuredContent).toMatchObject({
      status: 'ready',
      part: { path: 'Art. 1.' },
    });
    responses.push(cpRow());
    const rdArt575 = await advance(
      runToolContract(getActTool, { act: 'R.D. 1398/1930', part: 'art. 575' }),
    );
    expect(rdArt575.structuredContent).toMatchObject({
      status: 'part_not_found',
      candidate_paths: ['Codice Penale / Codice Penale-art. 575'],
    });

    // D.Lgs. 104/2010: allegato 1 shifts once to attachment 2 (c.p.a.), allegato 2 shifts to 3 (not a code annex).
    const cpa = { codice_redazionale: '010G0127', data_gu: '2010-07-07' };
    observeChange(cpa, '2099-12-31');
    const cpaZip = buildCodeZip(
      cpa.codice_redazionale,
      cpa.data_gu,
      '2010-07-02',
      '<attachment><doc name="Indice generale"><mainBody><p>Indice.</p></mainBody></doc></attachment><attachment><doc name="Allegato 1 Codice del processo amministrativo-art. 1"><mainBody><p>Effettivita.</p></mainBody></doc></attachment><attachment><doc name="Allegato 2 Norme di attuazione-art. 1"><mainBody><p>Attuazione.</p></mainBody></doc></attachment>',
    );
    cacheCurrentExport(
      cpa,
      await advance(readExportArchive(cpaZip, cpa, today, new AbortController().signal)),
      Date.now(),
    );
    const cpaRow = () =>
      searchRow(
        cpa.codice_redazionale,
        cpa.data_gu,
        'DECRETO LEGISLATIVO',
        'DECRETO LEGISLATIVO 2 luglio 2010, n. 104',
        '2010-07-02',
      );
    responses.push(cpaRow());
    const cpaAll1 = await advance(
      runToolContract(getActTool, { act: 'art. 1, allegato 1 D.Lgs. 104/2010' }),
    );
    expect(cpaAll1.structuredContent).toMatchObject({
      status: 'ready',
      part: {
        path: 'Allegato 1 Codice del processo amministrativo / Allegato 1 Codice del processo amministrativo-art. 1',
      },
    });
    responses.push(cpaRow());
    const cpaAll2 = await advance(
      runToolContract(getActTool, { act: 'art. 1, allegato 2 D.Lgs. 104/2010' }),
    );
    expect(cpaAll2.structuredContent).toMatchObject({
      status: 'ready',
      part: { path: 'Art. 1.' },
    });
    // URN :2 (not printed allegato) and bare c.p.a. select attachment 2 without shifting.
    responses.push(cpaRow());
    const cpaUrn = await advance(
      runToolContract(getActTool, {
        act: 'urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art1',
      }),
    );
    expect(cpaUrn.structuredContent).toMatchObject({
      status: 'ready',
      part: {
        path: 'Allegato 1 Codice del processo amministrativo / Allegato 1 Codice del processo amministrativo-art. 1',
      },
    });
    // Non-code act: embedded article defaults part; unshifted printed allegato 2 stays unscoped.
    const l241 = { codice_redazionale: '090G0294', data_gu: '1990-08-18' };
    observeChange(l241, '2099-12-31');
    const l241Zip = buildCodeZip(l241.codice_redazionale, l241.data_gu, '1990-08-07', '');
    cacheCurrentExport(
      l241,
      await advance(readExportArchive(l241Zip, l241, today, new AbortController().signal)),
      Date.now(),
    );
    responses.push(
      searchRow(
        l241.codice_redazionale,
        l241.data_gu,
        'LEGGE',
        'LEGGE 7 agosto 1990, n. 241',
        '1990-08-07',
      ),
    );
    expect(
      (await advance(runToolContract(getActTool, { act: 'art. 2 L. 241/1990' }))).structuredContent,
    ).toMatchObject({ status: 'ready', part: { path: 'Art. 2.' } });
    const dlgs36 = { codice_redazionale: '23G00044', data_gu: '2023-03-31' };
    observeChange(dlgs36, '2099-12-31');
    const dlgs36Zip = buildCodeZip(
      dlgs36.codice_redazionale,
      dlgs36.data_gu,
      '2023-03-31',
      '<attachment><doc name="Allegati - Indice allegati"><mainBody><p>Indice.</p></mainBody></doc></attachment><attachment><doc name="Allegati - Allegato I.01 art. 1"><mainBody><p>I01.</p></mainBody></doc></attachment>',
    );
    cacheCurrentExport(
      dlgs36,
      await advance(readExportArchive(dlgs36Zip, dlgs36, today, new AbortController().signal)),
      Date.now(),
    );
    responses.push(
      searchRow(
        dlgs36.codice_redazionale,
        dlgs36.data_gu,
        'DECRETO LEGISLATIVO',
        'DECRETO LEGISLATIVO 31 marzo 2023, n. 36',
        '2023-03-31',
      ),
    );
    expect(
      (
        await advance(
          runToolContract(getActTool, { act: 'allegato 2 D.Lgs. 36/2023', part: 'art. 1' }),
        )
      ).structuredContent,
    ).toMatchObject({ status: 'ready', part: { path: 'Art. 1.' } });
    // Bare c.p. with no part returns the whole grouped outline.
    responses.push(cpRow());
    const cpOutline = await advance(runToolContract(getActTool, { act: 'c.p.', depth: 1 }));
    expect(cpOutline.structuredContent).toMatchObject({
      status: 'ready',
      outline: [
        { kind: 'article', path: 'Art. 1.' },
        { kind: 'article', path: 'Art. 2.' },
        {
          kind: 'annex',
          label: 'Codice Penale',
          first_article: 'Codice Penale-art. 1',
          last_article: 'Codice Penale-art. 575 bis',
          children_omitted: 3,
        },
      ],
    });
  });

  it('separates authenticated c.c. and preleggi tokens, shares one cached export, and preserves annex across day-change refresh', async () => {
    const rd262 = { codice_redazionale: '042U0262', data_gu: '1942-04-04' };
    observeChange(rd262, '2099-12-31');
    const row = () =>
      searchRow(
        rd262.codice_redazionale,
        rd262.data_gu,
        'REGIO DECRETO',
        'REGIO DECRETO 16 marzo 1942, n. 262',
        '1942-03-16',
      );
    const att =
      '<attachment><doc name="Disposizioni sulla legge in generale-art. 1"><mainBody><p>Preleggi 1.</p></mainBody></doc></attachment><attachment><doc name="CODICE CIVILE-art. 1"><mainBody><p>Civile 1.</p></mainBody></doc></attachment>';
    const staleZip = buildCodeZip(
      rd262.codice_redazionale,
      rd262.data_gu,
      '1942-03-16',
      att,
      '2024-07-12',
    );
    const freshZip = buildCodeZip(
      rd262.codice_redazionale,
      rd262.data_gu,
      '1942-03-16',
      att,
      today,
    );
    const auth = { clientId: 'app', sub: 'reader', scopes: [], tenantId: 'code-tenant' };
    const context = { tenantId: 'code-tenant', auth };

    // Start c.c. with embedded article -> pending guidance names art. 1.
    responses.push(
      row(),
      new Response(providerToken, { status: 202 }),
      Response.json({ stato: 6 }, { status: 202, headers: { 'Retry-After': '0' } }),
    );
    const ccPending = await advance(
      runToolContract(getActTool, { act: 'art. 1 c.c.', wait_seconds: 0 }, { context }),
    );
    expect(ccPending.structuredContent).toMatchObject({
      status: 'pending',
      guidance: expect.stringContaining('part "art. 1"'),
    });
    expect(ccPending.structuredContent).not.toHaveProperty('notices');
    const ccToken = pendingToken(ccPending);

    // Same tenant starting c.c. with an explicit part override does not overwrite guidance with the embedded article.
    responses.push(row());
    const ccOverridePending = await advance(
      runToolContract(
        getActTool,
        { act: 'art. 1 c.c.', part: 'art. 99', wait_seconds: 0 },
        { context },
      ),
    );
    expect(ccOverridePending.structuredContent).toMatchObject({
      status: 'pending',
      guidance: expect.not.stringContaining('part "art. 1"'),
    });

    // Same tenant starting c.c. coalesces to the same token.
    responses.push(row());
    expect(
      pendingToken(
        await advance(runToolContract(getActTool, { act: 'c.c.', wait_seconds: 0 }, { context })),
      ),
    ).toBe(ccToken);
    // Pending list_versions omits notices.
    const pendingVersions = await runToolContract(
      listVersionsTool,
      { job_token: ccToken, wait_seconds: 0 },
      { context },
    );
    expect(pendingVersions.structuredContent).toMatchObject({ status: 'pending' });
    expect(pendingVersions.structuredContent).not.toHaveProperty('notices');

    // Same tenant starting preleggi gets a distinct token.
    const preTokenProvider = '00000000-0000-4000-8000-000000000088';
    responses.push(
      row(),
      new Response(preTokenProvider, { status: 202 }),
      Response.json({ stato: 6 }, { status: 202, headers: { 'Retry-After': '0' } }),
    );
    const preToken = pendingToken(
      await advance(runToolContract(getActTool, { act: 'preleggi', wait_seconds: 0 }, { context })),
    );
    expect(preToken).not.toBe(ccToken);

    // Unshifted printed allegato 1 R.D. 262/1942 does not collide with preleggi (annex 1) and reads decree art. 1.
    const rdTokenProvider = '00000000-0000-4000-8000-000000000077';
    responses.push(
      row(),
      new Response(rdTokenProvider, { status: 202 }),
      Response.json({ stato: 6 }, { status: 202, headers: { 'Retry-After': '0' } }),
    );
    const unshiftedToken = pendingToken(
      await advance(
        runToolContract(
          getActTool,
          { act: 'allegato 1 R.D. 262/1942', wait_seconds: 0 },
          { context },
        ),
      ),
    );
    expect(unshiftedToken).not.toBe(preToken);

    // Resuming c.c. hits an earlier extraction day (refreshRequired), submits replacement, preserves annex 2.
    queueDownload(staleZip);
    responses.push(
      new Response(providerToken, { status: 202 }),
      Response.json({ stato: 6 }, { status: 202, headers: { 'Retry-After': '0' } }),
    );
    queueDownload(freshZip);
    const ccReady = await advanceLong(
      runToolContract(getActTool, { job_token: ccToken, part: 'art. 1' }, { context }),
    );
    expect(ccReady.structuredContent).toMatchObject({
      status: 'ready',
      part: { path: 'CODICE CIVILE / CODICE CIVILE-art. 1' },
    });

    // Resuming preleggi reuses the cached export (0 upstream requests) and still scopes to annex 1.
    const before = fetch.mock.calls.length;
    const preReady = await runToolContract(
      getActTool,
      { job_token: preToken, part: 'art. 1' },
      { context },
    );
    expect(fetch).toHaveBeenCalledTimes(before);
    expect(preReady.structuredContent).toMatchObject({
      status: 'ready',
      part: {
        path: 'Disposizioni sulla legge in generale / Disposizioni sulla legge in generale-art. 1',
      },
    });
    // Resuming unshifted token reuses cache and reads decree Art. 1.
    const unshiftedReady = await runToolContract(
      getActTool,
      { job_token: unshiftedToken, part: 'art. 1' },
      { context },
    );
    expect(fetch).toHaveBeenCalledTimes(before);
    expect(unshiftedReady.structuredContent).toMatchObject({
      status: 'ready',
      part: { path: 'Art. 1.' },
    });
    // Resuming preleggi token in list_versions still returns whole-act lifecycle with 0 requests.
    const versions = await runToolContract(listVersionsTool, { job_token: preToken }, { context });
    expect(fetch).toHaveBeenCalledTimes(before);
    expect(versions.structuredContent).toMatchObject({ status: 'ready', total: 2 });
  });

  it('forwards lookup miss reasons on both export tools and advertises Gazzetta Ufficiale URLs', async () => {
    expect(getActTool.input.shape.act.description).toContain('Gazzetta Ufficiale URL');
    expect(listVersionsTool.input.shape.act.description).toContain('Gazzetta Ufficiale URL');
    for (const targetTool of [getActTool, listVersionsTool]) {
      const bad = await runToolContract(targetTool, { act: 'foo bar' });
      expect(bad.structuredContent).toMatchObject({
        status: 'not_found',
        found: false,
        reason: 'unrecognized_citation',
      });
      expect(bad.structuredContent).not.toHaveProperty('notices');

      const unsupported = await runToolContract(targetTool, { act: 'https://example.org/act' });
      expect(unsupported.structuredContent).toMatchObject({
        status: 'not_found',
        found: false,
        reason: 'unsupported_identifier',
      });

      responses.push(emptySearch(), emptySearch());
      const unknown = await advance(runToolContract(targetTool, { act: 'D.Lgs. 99999/2023' }));
      expect(unknown.structuredContent).toMatchObject({
        status: 'not_found',
        found: false,
        reason: 'unknown_act',
      });

      responses.push(
        emptySearch(),
        searchRow(
          '26G00244',
          '2026-11-30',
          'DECRETO-LEGGE',
          'DECRETO-LEGGE 30 novembre 2026, n. 220',
          '2026-11-30',
        ),
      );
      const mismatch = await advance(runToolContract(targetTool, { act: 'L. 220/2026' }));
      expect(mismatch.structuredContent).toMatchObject({
        status: 'not_found',
        found: false,
        reason: 'cited_type_mismatch',
      });

      responses.push(
        Response.json({
          numeroAttiTrovati: 2,
          listaAtti: [
            {
              codiceRedazionale: '20G00001',
              dataGU: '2020-01-01',
              denominazioneAtto: 'LEGGE',
              descrizioneAtto: 'LEGGE 1 gennaio 2020, n. 1',
              dataEmanazione: '2020-01-01',
            },
            {
              codiceRedazionale: '20G00002',
              dataGU: '2020-01-02',
              denominazioneAtto: 'DECRETO-LEGGE',
              descrizioneAtto: 'DECRETO-LEGGE 2 gennaio 2020, n. 1',
              dataEmanazione: '2020-01-02',
            },
          ],
        }),
      );
      const ambiguous = await advance(runToolContract(targetTool, { act: '1/2020' }));
      expect(ambiguous.structuredContent).toMatchObject({ status: 'ambiguous' });
      expect(ambiguous.structuredContent).not.toHaveProperty('reason');
      expect(ambiguous.structuredContent).not.toHaveProperty('notices');
    }
  });

  it('emits published_on and publication-date / empty-source notices on list_versions ready pages only', async () => {
    const verAct = { codice_redazionale: '24G00999', data_gu: '2024-01-01' };
    observeChange(verAct, '2099-12-31');
    const verZip = buildCodeZip(
      verAct.codice_redazionale,
      verAct.data_gu,
      '2024-01-01',
      '',
      today,
      (raw) =>
        raw
          .replace(
            /<lifecycle>.*<\/lifecycle>/s,
            '<lifecycle><eventRef eId="e0" date="2024-01-01" source="#orig"/><eventRef eId="e1" date="2024-02-01" source="#empty1"/><eventRef eId="e2" date="2024-03-01" source="#empty2"/></lifecycle>',
          )
          .replace(
            /<references>.*<\/references>/s,
            '<references><original eId="orig" href="/akn/it/act/legge/stato/2024-01-01/999"/><passiveRef eId="empty1" href=""/><passiveRef eId="empty2" href=""/></references>',
          ),
    );
    cacheCurrentExport(
      verAct,
      await advance(readExportArchive(verZip, verAct, today, new AbortController().signal)),
      Date.now(),
    );
    const row = () =>
      searchRow(
        verAct.codice_redazionale,
        verAct.data_gu,
        'LEGGE',
        'LEGGE 1 gennaio 2024, n. 999',
        '2024-01-01',
      );

    // Page 1 has two empty-source events -> publication-date notice + ONE empty-source notice.
    responses.push(row());
    const page1 = await advance(runToolContract(listVersionsTool, { act: verAct, limit: 2 }));
    expect(JSON.parse(text(page1))).toEqual(page1.structuredContent);
    const p1 = page1.structuredContent as {
      versions: Array<{ valid_from: string; published_on?: string; sources: unknown[] }>;
      notices?: string[];
    };
    expect(p1.versions.map((v) => [v.valid_from, v.published_on])).toEqual([
      ['2024-03-01', '2024-03-01'],
      ['2024-02-01', '2024-02-01'],
    ]);
    expect(p1.notices).toHaveLength(2);
    expect(p1.notices?.[0]).toContain('publication date');
    expect(p1.notices?.[0]).toContain('italylaw_get_provision');
    expect(p1.notices?.[1]).toContain('no source act');

    // Page 2 has only the sourced event -> publication-date notice only (no empty-source notice).
    responses.push(row());
    const page2 = await advance(
      runToolContract(listVersionsTool, { act: verAct, offset: 2, limit: 2 }),
    );
    const p2 = page2.structuredContent as { notices?: string[] };
    expect(p2.notices).toHaveLength(1);
    expect(p2.notices?.[0]).toContain('publication date');

    // Empty filtered page (total: 0) and past-end page (versions: []) still include publication-date notice only.
    responses.push(row());
    const empty = await advance(
      runToolContract(listVersionsTool, { act: verAct, from: '2024-04-01', to: '2024-05-01' }),
    );
    expect(empty.structuredContent).toMatchObject({
      status: 'ready',
      total: 0,
      versions: [],
      notices: [expect.stringContaining('publication date')],
    });
    expect(empty.structuredContent).not.toHaveProperty('from');
    expect(empty.structuredContent).not.toHaveProperty('to');

    responses.push(row());
    const pastEnd = await advance(runToolContract(listVersionsTool, { act: verAct, offset: 10 }));
    expect(pastEnd.structuredContent).toMatchObject({
      status: 'ready',
      total: 3,
      versions: [],
      notices: [expect.stringContaining('publication date')],
    });

    // Descriptions document publication-date semantics and name published_on on valid_from.
    expect(listVersionsTool.description).toContain('publication date');
    expect(listVersionsTool.input.shape.from.description).toContain('publication date');
    expect(listVersionsTool.input.shape.to.description).toContain('publication date');
    const versionShape = listVersionsTool.output.shape.versions.unwrap().element.shape;
    expect(versionShape.valid_from.description).toContain('published_on');
    expect(versionShape.published_on.description).toContain('publication date');
  });
});
