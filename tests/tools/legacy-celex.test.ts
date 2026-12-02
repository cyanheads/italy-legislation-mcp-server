/** @fileoverview Wire regression for CELEX identifiers derived from act titles. */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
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
