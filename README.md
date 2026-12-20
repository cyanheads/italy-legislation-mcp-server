<div align="center">
  <h1>@cyanheads/italy-legislation-mcp-server</h1>
  <p><b>Search Italian state legislation in Normattiva, resolve citations, read articles in force on any date, and trace amendments via MCP. STDIO or Streamable HTTP.</b>
  <div>7 Tools · 1 Skill</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.7-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/italy-legislation-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/italy-legislation-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/italy-legislation-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/italy-legislation-mcp-server/releases/latest/download/italy-legislation-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22italy-legislation-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fitaly-legislation-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://italy-legislation.caseyjhand.com/mcp](https://italy-legislation.caseyjhand.com/mcp)

</div>

---

## Overview

Italian state legislation from Normattiva, published by the Istituto Poligrafico e Zecca dello Stato. Search acts, resolve citations to their Gazzetta Ufficiale publication, read articles as originally published or in force on a given date, browse the current consolidated text and its lifecycle, and follow recent changes. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above.

The [Italian legislation guide](./skills/italy-legislation-guide/SKILL.md) covers publication identity, version selection, and following amendments. MCP clients can read it at `skill://italy-legislation-guide/SKILL.md`.

### Tools

| Tool | Description |
|:---|:---|
| `italylaw_search_acts` | Search acts by Italian words, act type, number, enactment, publication or entry-into-force dates, and consolidation status |
| `italylaw_lookup_citation` | Resolve Italian citations, code abbreviations, URN:NIR, ELI, and Normattiva or Gazzetta Ufficiale links to Gazzetta Ufficiale publications |
| `italylaw_get_provision` | Read articles, commi, and lettere as originally published or in force on a date |
| `italylaw_get_act` | Read the current consolidated act as an outline or the full text of one part |
| `italylaw_list_versions` | List an act's dated lifecycle events with their source instruments and parliamentary bills |
| `italylaw_track_changes` | List changes to consolidated acts in a date window, with the modifying acts |
| `italylaw_list_reference` | Look up act types, code abbreviations, identifier syntax, coverage, error codes, and bulk collections |

## Capability reference

### `italylaw_search_acts` <sub>tool</sub>

- `query` matches all Italian search words and honors quoted phrases, including with `type` (e.g. `PLE` or `LEGGE`), `year`, or both. `title_words` searches titles only. It and filters such as `number`, enactment `month` / `day`, enactment or publication date ranges, `in_force_on`, and `status` use advanced search, where words can match individually and quotes do not enforce a phrase.
- `in_force_on` includes acts that had entered into force by that day, including acts since repealed. `status` selects Normattiva’s consolidation class (`unamended`, `amended`, `repealed`). Use `italylaw_get_provision` with `as_of` for an article’s wording on a date.
- Up to 500 acts per page (default 25), sorted `newest` or `oldest` by publication; continue with `next_offset`. A larger `limit` is served at 500 with a notice
- Each act carries its GU coordinates (`codice_redazionale`, `data_gu`), `eli`, `urn` where established, and `eu_references` for EU directives, regulations and framework decisions named in the title, in first-mention order with a CELEX ID where one can be derived. For EU transposition research, verify the exact instrument in `eu_references` or the returned title.
- To return all breakdowns, pass `"facets":["type","year","issuer"]`. Select individual categories as needed. Omitting the selector or passing `[]` omits `facets` from the response.

---

### `italylaw_lookup_citation` <sub>tool</sub>

- Submit up to 100 citations, including long and short Italian forms (`Legge 1° dicembre 1970, n. 898`, `art. 3-bis della L. 241/1990`), code aliases (`Cost.`, `c.c.`, `c.p.`, `c.p.c.`, `c.p.p.`), URN:NIR (including trailing empty `!vig=`), ELI (including Gazzetta Ufficiale `/sg`), and Normattiva or Gazzetta Ufficiale page URLs.
- Other forms include `legge n. 241 del 1990`, `R.D.L. 1796/1925`, `cod. pen.`, `cod. proc. civ.` and `preleggi` (annex 1 of R.D. 262/1942). `italylaw_list_reference` lists the code aliases, including `C.d.S.`, `TUIR`, `c.nav.` and `c.p.a.`, with their article locations. A two-digit year searches 19YY and also 20YY when that year has begun in Rome. Select a Gazzetta publication from the candidates when both match.
- Each result is `found` (with `act`, a reusable `act_ref`, and any `provision` and `date_selection` the citation names), `ambiguous` (with `candidates`), or `not_found` with a typed `reason`
- Each call processes up to 25 citations within 50 seconds. Resubmit `unprocessed` to continue in the original order.

---

### `italylaw_get_provision` <sub>tool</sub>

- `act` (GU coordinates, or a citation, URN:NIR, ELI, or Normattiva or Gazzetta Ufficiale URL) plus up to 10 `provisions` per call, as text (`art. 3-bis, comma 1, lettera a`, including decimal articles such as `518.1` and `416-bis.1` and suffixes `bis`–`tricies`) or `{ article, suffix, annex, comma, letter }`; a citation that names an article can stand alone. `annex` counts the attachments in the order Normattiva publishes them, so a preceding unnumbered attachment such as an index shifts later annexes above their printed number (and a printed number can return an earlier annex instead of missing). `allegato N` translates where an offset is recorded (D.Lgs. 104/2010) and emits a notice otherwise
- `as_of` (a Rome calendar date) or `original: true`, defaulting to the text in force today in Rome; `outline: true` lists an article's addressable commi, and a whole article over 12,000 characters with several commi comes back as that outline
- Arbitrary historical `as_of` dates need an act with a `urn` accepted by Normattiva's article API. Acts without one, and regi decreti-legge, are read in both their current and original (`original: true`) forms, including during *vacatio legis*: a dated read answers when the current form was already in force, and otherwise the result suggests `original: true` or links the official page
- Each result is `found` (with `text_markdown`, `valid_from` / `valid_to`, `scheduled`, and `text_source`), `not_found` with a typed `reason`, `ambiguous`, `outline`, `upstream_refused`, or `unsupported_address`; act-level misses also carry a typed `reason`, and selectors past the cap or the 50-second budget return in `unprocessed`
- A `partial: true` outline can end before the article does. Use `italylaw_get_act` for the full current article or follow the official link for the original or dated version. Plain-text articles with no printed comma numbers can still be read as a whole, and annexes without numbered articles can be read with `article: "1"` (plus an optional suffix)

---

### `italylaw_get_act` <sub>tool</sub>

- `act` or a pending `job_token`; `part` takes an exact outline `path` or an unambiguous article, section, preamble, or annex label, and `outline: true` narrows the outline to that part. When `act` embeds an article, it sets the default `part`; when `act` names a verified code annex (such as `c.c.`, `c.p.`, or `c.p.a.`), article selectors in `part` scope to that code instead of falling back to the approving decree. Omit `part` for the whole outline
- For a large code, start with `depth: 1`; per-article code and annex attachments are grouped under their parent attachment for compact top-level outlines. A node with `children_omitted` has more entries. Pass its `path` as `part` with `outline: true, depth: 2` to see its immediate children.
- Reads the current text only, from Normattiva's Akoma Ntoso export. An unamended act published but not yet in force returns its published text with `scheduled: true` and its entry-into-force date as `expression_date`.
- Both export tools count `wait_seconds` (0–45, default 30) from the start of each call. Zero submits and confirms without polling. Setup and download can outlast the polling budget. An export still running returns `status: "pending"` with a `job_token` and `retry_after_seconds`
- `status` is `ready`, `pending`, `busy`, `part_not_found` (with `candidate_paths` for an ambiguous label or near-matching attachment articles and annex labels), `not_found` (with a typed `reason`), or `ambiguous`

---

### `italylaw_list_versions` <sub>tool</sub>

- `act` or a pending `job_token` (shared with `italylaw_get_act`), with inclusive `from` / `to` instrument GU publication dates; `limit` (default 25) and `offset` page the events, newest first
- Each version carries `published_on` (the same date as `valid_from`), `event_id`, and `sources[]`, the instruments behind the event with a URN where derivable; `bills[]` lists parliamentary bills, `coverage_from` gives the original GU publication date, and `ready` responses carry `notices` (documenting GU publication-date semantics, plus a note when any event on the page has no linked source act, such as a court ruling or GU notice)
- Event dates are the underlying instrument's Gazzetta Ufficiale publication dates, not entry-into-force dates (article text can change later); for one article's wording and validity dates, use `italylaw_get_provision`

---

### `italylaw_track_changes` <sub>tool</sub>

- Inclusive `from` and `to` Rome dates, both or neither; omitted, today and the six days before. `limit` (default 25) and `offset` page the rows, newest change first. By default, unfiltered multi-day windows report each act only at its latest change in each window read and include a notice when the window has changes; pass `all_changes: true` (or query single-day windows) to scan active change dates for earlier changes as well
- To find the acts a decree amended, pass its citation or GU coordinates as `modified_by` and start the window at its GU publication date. The total and pages cover changes that name that decree.
- Each row is one act and change date (`last_modified`) with `modifiers[]`, each a code whose `resolution` is `resolved` (with the modifying `act`), `constitutional_court` (parsed `T-` ruling with `ruling: { number, year, label }`), `notice_code`, `unresolved`, or `temporarily_unavailable`
- A single day that fills Normattiva's change feed fails as `change_window_overflow`, naming the day and the windows that skip it; a window too large to read within the call deadline fails as `change_window_too_expensive`, so split it

---

### `italylaw_list_reference` <sub>tool</sub>

- `topic`: `act_types` (with status classes), `identifiers`, `codes`, `collections`, `coverage`, `errors`, or `all` (default)
- Offline except `collections`, which reads Normattiva's bulk collection list and caches it for 24 hours; when Normattiva is busy or unreachable, the other sections still return, with a notice

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Normattiva-specific:

- Normattiva Open Data API, keyless; every request goes through one queue that sends one request at a time, at least 2.5 s apart, so concurrent calls wait their turn
- Search words and returned text are Italian; `((…))` in legal text marks wording an amendment changed or inserted
- Covers numbered Italian state acts, the Constitution and the codes included; regional law and case law are outside Normattiva
- Calls that can outlast one request run under a 50-second deadline: batch tools return what they finished with the rest in `unprocessed`, and export reads return a `job_token` that either `italylaw_get_act` or `italylaw_list_versions` resumes. Tokens last up to 24 hours, don't survive a restart, and work as bearer tokens when auth is off

Agent-friendly output:

- Provenance on every response: a `source` block with the Normattiva CC BY 4.0 attribution and the notice that the printed Gazzetta Ufficiale prevails
- Exact publication identity: acts carry GU coordinates beside `urn`, `eli`, and `normattiva_url`, and an ambiguous reference lists every matching publication in `candidates`
- Discriminated outcomes: per-item `status` and typed `reason` on citation and provision results, and `pending` / `busy` export states with `retry_after_seconds`

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http italy-legislation-mcp-server https://italy-legislation.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add italy-legislation-mcp-server -- npx -y @cyanheads/italy-legislation-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "italy-legislation-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/italy-legislation-mcp-server"]
    }
  }
}
```

For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `ITALYLAW_CLAMP_LIMITS` | Accept up to 100 citations and return the unprocessed suffix. Set to `false` to advertise and enforce a 25-citation input limit. | `true` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/italy-legislation-mcp-server.git
  cd italy-legislation-mcp-server && bun install
  cp .env.example .env
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 127.0.0.1:3010:3010 ghcr.io/cyanheads/italy-legislation-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/italy-legislation-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/italy-legislation-mcp-server:latest"]`. To build locally, `docker build -t italy-legislation-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`), plus the export fields `italylaw_get_act` and `italylaw_list_versions` share. |
| `src/services/normattiva` | Normattiva service layer — paced HTTP transport and client, search, citation resolution, provision reads, the change feed, and export jobs with their bounded cache. |
| `src/domain` | Network-free legal logic — citation and address parsing, act-type and code-alias vocabulary, CELEX derivation, and readers for article HTML and Akoma Ntoso XML. |
| `tests/` | Unit and integration tests, mirroring the `src/` structure. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools and resources in the `createApp()` arrays in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

Fonte: Normattiva (www.normattiva.it), Istituto Poligrafico e Zecca dello Stato, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The legislative data are free, non-authentic, and reformatted by this server; the printed Gazzetta Ufficiale prevails. See the [Normattiva Open Data terms](https://dati.normattiva.it/Dati-disponibili).
