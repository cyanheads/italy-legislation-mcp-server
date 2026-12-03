/** @fileoverview Wire regression for CELEX identifiers derived from act titles. */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/lookup-citation.tool.js';
import { searchActsTool } from '@/mcp-server/tools/definitions/search-acts.tool.js';

afterEach(() => vi.unstubAllGlobals());

it('derives CELEX for four-digit, legacy EC and legacy EEC citations while preserving ambiguous numbering', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      numeroAttiTrovati: 1,
      listaAtti: [
        {
          codiceRedazionale: '18G00129',
          dataGU: '2018-09-04',
          dataEmanazione: '2018-08-10',
          denominazioneAtto: 'DECRETO LEGISLATIVO',
          descrizioneAtto: 'DECRETO LEGISLATIVO 10 agosto 2018, n. 101',
          titoloAtto:
            'Regolamento (UE) 2016/679, direttiva 95/46/CE, direttiva 89/391/CEE e direttiva (UE) 19/46.',
        },
      ],
    }),
  );
  vi.stubGlobal('fetch', fetch);

  const result = await runToolContract(searchActsTool, { type: 'PLL', year: 2018, number: 101 });

  expect(fetch).toHaveBeenCalledOnce();
  expect(result.isError).not.toBe(true);
  const expected = [
    {
      kind: 'regulation',
      number: '2016/679',
      label: 'Regolamento (UE) 2016/679',
      celex: '32016R0679',
    },
    { kind: 'directive', number: '95/46', label: 'direttiva 95/46/CE', celex: '31995L0046' },
    { kind: 'directive', number: '89/391', label: 'direttiva 89/391/CEE', celex: '31989L0391' },
    { kind: 'directive', number: '19/46', label: 'direttiva (UE) 19/46' },
  ];
  const structured = result.structuredContent;
  if (!structured || typeof structured !== 'object' || !('acts' in structured)) {
    throw new Error('Missing structured acts.');
  }
  expect(structured.acts).toEqual([expect.objectContaining({ eu_references: expected })]);
  const content = result.content.find((block) => block.type === 'text');
  if (content?.type !== 'text') throw new Error('Missing JSON text result.');
  expect(JSON.parse(content.text)).toEqual(structured);
});

it('returns framework decisions and ordered, deduplicated Euratom references on both surfaces', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      numeroAttiTrovati: 1,
      listaAtti: [
        {
          codiceRedazionale: '17G00052',
          dataGU: '2017-03-30',
          dataEmanazione: '2017-03-15',
          denominazioneAtto: 'DECRETO LEGISLATIVO',
          descrizioneAtto: 'DECRETO LEGISLATIVO 15 marzo 2017, n. 38',
          titoloAtto:
            'Decisione quadro 2003/568/GAI, direttive n. 89/618/Euratom e n. 96/29/Euratom, regolamento (Euratom) n. 3954/87 e direttiva 96/29/Euratom.',
        },
      ],
    }),
  );
  vi.stubGlobal('fetch', fetch);
  const result = await runToolContract(lookupCitationTool, { citations: ['D.Lgs. 38/2017'] });
  expect(fetch).toHaveBeenCalledOnce();
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    results: [
      {
        act: {
          eu_references: [
            {
              kind: 'framework_decision',
              number: '2003/568',
              label: 'Decisione quadro 2003/568/GAI',
              celex: '32003F0568',
            },
            {
              kind: 'directive',
              number: '89/618',
              label: 'direttive n. 89/618/Euratom',
              celex: '31989L0618',
            },
            { kind: 'directive', number: '96/29', label: 'n. 96/29/Euratom', celex: '31996L0029' },
            {
              kind: 'regulation',
              number: '3954/87',
              label: 'regolamento (Euratom) n. 3954/87',
              celex: '31987R3954',
            },
          ],
        },
      },
    ],
  });
  const content = result.content[0];
  if (content?.type !== 'text') throw new Error('Missing JSON text result.');
  expect(JSON.parse(content.text)).toEqual(result.structuredContent);
});
