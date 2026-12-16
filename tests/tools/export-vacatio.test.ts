/**
 * @fileoverview Both current-export tools on an act published but not yet in force, over MCP.
 * @module tests/tools/export-vacatio.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { getActTool } from '@/mcp-server/tools/definitions/get-act.tool.js';
import { listVersionsTool } from '@/mcp-server/tools/definitions/list-versions.tool.js';
import { readFreshExport } from '@/services/normattiva/current-export-cache.js';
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

/**
 * The export tools date their output by today's calendar day in Rome, so these cases move the
 * system clock. They keep their own module scope, and the clock only moves forward: the shared
 * request pacer spaces requests by wall-clock time.
 */

interface Capture {
  act: { codice_redazionale: string; data_gu: string };
  row: { denominazioneAtto: string; descrizioneAtto: string; dataEmanazione: string };
  zip: (extraction: string) => Uint8Array<ArrayBuffer>;
}

// D.Lgs. 18 novembre 2026, n. 227: published 2026-12-07, in force 2026-12-22.
const dlgs227: Capture = {
  act: { codice_redazionale: '26G00245', data_gu: '2026-12-07' },
  row: {
    denominazioneAtto: 'DECRETO LEGISLATIVO',
    descrizioneAtto: 'DECRETO LEGISLATIVO 18 novembre 2026, n. 227',
    dataEmanazione: '2026-11-18',
  },
  zip: (extraction) =>
    exportZip(
      `DECRETO LEGISLATIVO_20261118_227/2026-12-07_26G00245_VIGENZA_${extraction}_V0.xml`,
      () => readFixture('normattiva-26G00245.xml'),
    ),
};

// D.L. 30 novembre 2026, n. 220: published 2026-11-30, in force 2026-12-01.
const dl220: Capture = {
  act: { codice_redazionale: '26G00244', data_gu: '2026-11-30' },
  row: {
    denominazioneAtto: 'DECRETO-LEGGE',
    descrizioneAtto: 'DECRETO-LEGGE 30 novembre 2026, n. 220',
    dataEmanazione: '2026-11-30',
  },
  zip: (extraction) =>
    exportZip(`DECRETO-LEGGE_20261130_220/2026-11-30_26G00244_VIGENZA_${extraction}_V0.xml`, () =>
      readFixture('normattiva-26G00244.xml'),
    ),
};

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-11T09:30:00Z'));
  vi.stubGlobal('fetch', fetch);
});

afterEach(() => {
  expect(responses.splice(0)).toEqual([]);
  fetch.mockClear();
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Move the clock forward to mid-morning of a Rome calendar day. */
function onRomeDay(day: string) {
  const target = Date.parse(`${day}T09:30:00Z`);
  if (target < Date.now()) throw new Error(`The clock is already past ${day}.`);
  vi.setSystemTime(target);
}

function search({ act, row }: Capture): Response {
  return Response.json({
    numeroAttiTrovati: 1,
    listaAtti: [{ codiceRedazionale: act.codice_redazionale, dataGU: act.data_gu, ...row }],
  });
}

function queueExport(capture: Capture, extraction: string) {
  responses.push(
    search(capture),
    new Response(providerToken, { status: 202 }),
    Response.json({ stato: 6 }, { status: 202, headers: { 'Retry-After': '0' } }),
    new Response(null, { status: 303, headers: { 'x-ipzs-location': download } }),
    new Response(capture.zip(extraction)),
  );
}

function ready(result: Result, { act }: Capture) {
  expect(result.isError, text(result)).not.toBe(true);
  expect(JSON.parse(text(result))).toEqual(result.structuredContent);
  expect(result.structuredContent).toMatchObject({ status: 'ready', act });
  return result.structuredContent;
}

it('serves an act in vacatio legis on both export tools and marks it scheduled', async () => {
  onRomeDay('2026-12-11');
  queueExport(dlgs227, '2026-12-11');
  const outline = ready(
    await advance(runToolContract(getActTool, { act: dlgs227.act, depth: 1 })),
    dlgs227,
  );
  expect(outline).toMatchObject({
    expression_date: '2026-12-22',
    extracted_on: '2026-12-11',
    scheduled: true,
    version_count: 1,
  });
  expect(
    getActTool.output
      .parse(outline)
      .outline?.filter((node) => node.kind === 'article')
      .map((node) => node.path),
  ).toEqual(['Art. 1.', 'Art. 2.', 'Art. 3.', 'Art. 4.', 'Art. 5.']);

  responses.push(search(dlgs227));
  const versions = ready(
    await advance(runToolContract(listVersionsTool, { act: dlgs227.act })),
    dlgs227,
  );
  expect(versions).toMatchObject({
    expression_date: '2026-12-22',
    extracted_on: '2026-12-11',
    scheduled: true,
    coverage_from: '2026-12-07',
    total: 1,
    versions: [
      {
        number: 0,
        valid_from: '2026-12-07',
        published_on: '2026-12-07',
        event_id: 'eventRef_0',
        sources: [{ urn: 'urn:nir:stato:decreto.legislativo:2026-11-18;227' }],
      },
    ],
    notices: [expect.stringContaining('publication date')],
  });
  // The versions call reused the validated export: one discovery search, no second export.
  expect(fetch).toHaveBeenCalledTimes(6);
  // The text takes effect on 2026-12-22, so provision reads cannot treat it as today's text.
  expect(readFreshExport(dlgs227.act, '2026-12-11')).toBeUndefined();
});

it('drops the scheduled flag from the export extracted on the entry-into-force day', async () => {
  onRomeDay('2026-12-22');
  queueExport(dlgs227, '2026-12-22');
  const outline = ready(
    await advance(runToolContract(getActTool, { act: dlgs227.act, depth: 1 })),
    dlgs227,
  );
  expect(outline).toMatchObject({ expression_date: '2026-12-22', extracted_on: '2026-12-22' });
  expect(outline).not.toHaveProperty('scheduled');

  responses.push(search(dlgs227));
  const versions = ready(
    await advance(runToolContract(listVersionsTool, { act: dlgs227.act })),
    dlgs227,
  );
  expect(versions).toMatchObject({ expression_date: '2026-12-22', total: 1 });
  expect(versions).not.toHaveProperty('scheduled');
  expect(readFreshExport(dlgs227.act, '2026-12-22')).toMatchObject({
    extracted_on: '2026-12-22',
  });
});

it('adds no scheduled key for an act already in force', async () => {
  onRomeDay('2026-12-23');
  queueExport(dl220, '2026-12-23');
  const outline = ready(
    await advance(runToolContract(getActTool, { act: dl220.act, depth: 1 })),
    dl220,
  );
  expect(outline).toMatchObject({ expression_date: '2026-12-01', extracted_on: '2026-12-23' });
  expect(outline).not.toHaveProperty('scheduled');

  responses.push(search(dl220));
  const versions = ready(
    await advance(runToolContract(listVersionsTool, { act: dl220.act })),
    dl220,
  );
  expect(versions).toMatchObject({ expression_date: '2026-12-01', total: 1 });
  expect(versions).not.toHaveProperty('scheduled');
});
