/**
 * @fileoverview Request and response shapes for the Normattiva Open Data API.
 * @module services/normattiva/normattiva-dto
 */

import { z } from 'zod';

type PagedSearch = {
  orderType: 'recente' | 'vecchio';
  paginazione: { paginaCorrente: number; numeroElementiPerPagina: number };
  limitaAnniVigenza?: boolean;
};

/** Text search with optional type and enactment-year facets. */
export type NormattivaSimpleSearch = PagedSearch & {
  testoRicerca: string;
  filtriMap?: { codice_tipo_provvedimento?: string; anno_provvedimento?: string };
};

/** Structured search request using the production portal's field names. */
export type NormattivaAdvancedSearch = PagedSearch & {
  testoRicerca?: string;
  titoloRicerca?: string;
  denominazioneAtto?: string;
  numeroProvvedimento?: number;
  giornoProvvedimento?: number;
  meseProvvedimento?: number;
  annoProvvedimento?: number;
  dataInizioEmanazione?: string;
  dataFineEmanazione?: string;
  dataInizioPubProvvedimento?: string;
  dataFinePubProvvedimento?: string;
  vigenza?: string;
  classeProvvedimento?: '1' | '2' | '3';
};

/** Rome-offset instants delimiting an inclusive change feed window. */
export type NormattivaChangeWindow = {
  dataInizioAggiornamento: string;
  dataFineAggiornamento: string;
};

/** Exact Gazzetta publication coordinates and supported article selectors. */
export type NormattivaCoordinatesRequest = {
  dataGU: string;
  codiceRedazionale: string;
  idArticolo: number;
  sottoArticolo: number;
  sottoArticolo1: number;
  flagTipoArticolo?: number;
  dataVigenza?: string;
  tipoDettaglio?: 'originario';
};

/** Verified single-act filters for a current AKN export. */
export type NormattivaExportFilters = {
  filtriMap: { codice_tipo_provvedimento: string };
  numeroProvvedimento?: number;
  annoProvvedimento?: number;
  meseProvvedimento?: number;
  giornoProvvedimento?: number;
};

const optionalText = z.string().nullish();
const optionalInteger = z.number().int().nullish();
const codiceRedazionale = z.string().regex(/^[A-Z0-9]+$/i);

const searchRowSchema = z.object({
  dataGU: z.iso.date(),
  codiceRedazionale,
  numeroGU: optionalText,
  titoloAtto: optionalText,
  denominazioneAtto: optionalText,
  descrizioneAtto: optionalText,
  numeroAtto: optionalText,
  numeroAttoAlfanumerico: optionalText,
  numeroProvvedimento: optionalText,
  giornoProvvedimento: optionalText,
  meseProvvedimento: optionalText,
  annoProvvedimento: optionalText,
  dataEmanazione: optionalText,
  numeroSupplemento: optionalText,
  tipoSupplemento: optionalText,
  dataUltimaModifica: z.iso.date().nullish(),
  ultimiAttiModificanti: optionalText,
});

/** Validated act row from search or the change feed. */
export type NormattivaSearchRow = z.infer<typeof searchRowSchema>;

const facetSchema = z.object({
  codice: z.string(),
  descrizione: optionalText,
  valore: z.number().int().nonnegative().nullish(),
});

/** Search response with exact GU row identities and provider paging metadata. */
export const searchPageSchema = z.object({
  listaAtti: z.array(searchRowSchema),
  numeroAttiTrovati: z.number().int().nonnegative(),
  paginaCorrente: optionalInteger,
  numeroPagine: optionalInteger,
  numeroElementiPerPagina: optionalInteger,
  facetMap: z.record(z.string(), z.array(facetSchema)).nullish(),
});

/** Validated search or change feed page. */
export type NormattivaSearchPage = z.infer<typeof searchPageSchema>;

const detailActSchema = z.object({
  titolo: z.string().min(1),
  sottoTitolo: optionalText,
  articoloHtml: optionalText,
  tipoProvvedimentoDescrizione: optionalText,
  tipoProvvedimentoCodice: optionalText,
  annoProvvedimento: optionalInteger,
  meseProvvedimento: optionalInteger,
  giornoProvvedimento: optionalInteger,
  numeroProvvedimento: optionalInteger,
  tipoSupplementoCode: optionalText,
  numeroSupplemento: optionalInteger,
  annoGU: optionalInteger,
  meseGU: optionalInteger,
  giornoGU: optionalInteger,
  numeroGU: optionalInteger,
  dataGU: optionalText,
  codiceRedazionale: codiceRedazionale.nullish(),
  dataPubblicazioneInGazzetta: optionalText,
  articoloDataInizioVigenza: z
    .string()
    .regex(/^(?:0|\d{8})$/)
    .nullish(),
  articoloDataFineVigenza: z
    .string()
    .regex(/^\d{8}$/)
    .nullish(),
  testoInVigore: optionalText,
});

/** One act or candidate supplied by the detail endpoints. */
export type NormattivaDetailAct = z.infer<typeof detailActSchema>;

/** Detail API JSON envelope. */
export const detailEnvelopeSchema = z.object({
  code: optionalText,
  message: optionalText,
  success: z.boolean().optional(),
  data: z
    .object({
      atto: detailActSchema.nullish(),
      lista: z.array(detailActSchema).nullish(),
      message: optionalText,
    })
    .nullish(),
});

/** Exact blank body returned for a missing article on the URN detail route. */
export const blankArticleMissSchema = z.strictObject({
  message: z.literal(''),
  code: z.null(),
});

/** A verified detail, ambiguity, recognized miss or URN transport refusal. */
export type NormattivaDetailResult =
  | { status: 'found'; act: NormattivaDetailAct & { articoloHtml: string } }
  | { status: 'ambiguous'; candidates: NormattivaDetailAct[] }
  | { status: 'not_found'; reason: 'article_absent' | 'unknown_act'; codiceRedazionale?: string }
  | { status: 'unsupported_address' }
  | { status: 'upstream_refused'; retryAfterSeconds?: number };

const collectionSchema = z.object({
  nomeCollezione: z.string().min(1),
  formatoCollezione: z.string().min(1),
  descrizioneFormatoCollezione: optionalText,
  dataCreazione: z.iso.date().nullish(),
  numeroAtti: z.number().int().nonnegative().nullish(),
  formatoRichiesta: optionalText,
});

/** Collection variants in the provider's source order. */
export const collectionsSchema = z.array(collectionSchema);

/** A validated upstream collection variant. */
export type NormattivaCollection = z.infer<typeof collectionSchema>;

/** An export status envelope with documented numeric state. */
export const exportStatusSchema = z.object({
  stato: z.literal([0, 1, 2, 3, 4, 5, 6]),
  percentuale: z.number().min(0).max(100).nullish(),
});

/** Error envelope used to classify known provider codes without exposing messages. */
export const errorEnvelopeSchema = z.object({
  code: z.union([z.string(), z.number().int()]).nullish(),
  message: optionalText,
});

/** A server-owned export handle. */
export const exportTokenSchema = z.uuid();

/** Confirmation and polling states consumed by the export service. */
export type NormattivaExportStatus =
  | { status: 'pending'; state: 0 | 1 | 2 | 6; percent?: number; retryAfterSeconds?: number }
  | { status: 'ready'; percent?: number }
  | { status: 'busy'; retryAfterSeconds?: number };
