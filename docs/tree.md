# italy-legislation-mcp-server - Directory Structure

Generated on: 2026-12-16 20:32:05

```text
italy-legislation-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── italy-legislation-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── domain/
│   │   ├── akn-lifecycle.ts
│   │   ├── akn-uri.ts
│   │   ├── akn-xml.ts
│   │   ├── akn.ts
│   │   ├── article-html.ts
│   │   ├── celex.ts
│   │   ├── citations.ts
│   │   ├── contracts.ts
│   │   ├── legal-markup.ts
│   │   ├── legal-text.ts
│   │   └── reference.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── get-act.tool.ts
│   │       │   ├── get-provision.tool.ts
│   │       │   ├── list-reference.tool.ts
│   │       │   ├── list-versions.tool.ts
│   │       │   ├── lookup-citation.tool.ts
│   │       │   ├── search-acts.tool.ts
│   │       │   └── track-changes.tool.ts
│   │       └── export-schemas.ts
│   ├── services/
│   │   └── normattiva/
│   │       ├── act-from-detail.ts
│   │       ├── current-export-cache.ts
│   │       ├── discovery-service.ts
│   │       ├── export-admission.ts
│   │       ├── export-archive.ts
│   │       ├── export-filters.ts
│   │       ├── export-service.ts
│   │       ├── normattiva-client.ts
│   │       ├── normattiva-dto.ts
│   │       ├── normattiva-transport.ts
│   │       ├── provision-contract.ts
│   │       ├── provision-detail.ts
│   │       ├── provision-service.ts
│   │       ├── search-acts.ts
│   │       └── track-changes.ts
│   └── index.ts
├── tests/
│   ├── domain/
│   │   ├── akn-uri.test.ts
│   │   ├── citations.test.ts
│   │   └── legal-documents.test.ts
│   ├── fixtures/
│   │   ├── normattiva-047U0001.xml
│   │   ├── normattiva-26G00231.xml
│   │   ├── normattiva-26G00244.xml
│   │   ├── normattiva-26G00245.xml
│   │   ├── normattiva-cc-2545sexdecies-coords.json
│   │   ├── normattiva-cp-416bis1-coords.json
│   │   ├── normattiva-cp-518dot1-coords.json
│   │   ├── normattiva-cp-518undevicies-coords.json
│   │   ├── normattiva-cp-609nonies-coords.json
│   │   ├── normattiva-cpc-473bis12-coords.json
│   │   ├── normattiva-dlgs104-2010-annex2-art1.html
│   │   ├── normattiva-dlgs104-2010-annex3-art1-coords.json
│   │   ├── normattiva-dlgs104-2010-annex3-art13-coords.json
│   │   ├── normattiva-dlgs174-2016-annex2-art1-coords.json
│   │   ├── normattiva-dlgs206-2005-annex2-art1septies-20261205.html
│   │   ├── normattiva-dlgs206-2005-art144bis.html
│   │   ├── normattiva-dlgs259-2003-98viciessemel-coords.json
│   │   ├── normattiva-dlgs36-2023-annex1-art1.html
│   │   ├── normattiva-dlgs36-2023-annex2-art1-coords.json
│   │   ├── normattiva-dlgs36-2023-annex2-art1-orig.json
│   │   ├── normattiva-dlgs81-2008-annex1-art1.html
│   │   ├── normattiva-dlgs81-2008-annex1-art2.html
│   │   ├── normattiva-dm224-2026-art1-orig.json
│   │   ├── normattiva-dm224-2026-art1-today.json
│   │   ├── normattiva-l127-1997-art6.html
│   │   ├── normattiva-l241-1990-art21octies-coords.json
│   │   ├── normattiva-rdl1578-1933-art17-orig.json
│   │   └── normattiva-tuir-art10.html
│   ├── helpers/
│   │   ├── export-upstream.ts
│   │   ├── fixtures.ts
│   │   └── linear-time.ts
│   ├── services/
│   │   ├── normattiva/
│   │   │   ├── normattiva-client.test.ts
│   │   │   └── provision-detail.test.ts
│   │   └── pagination.test.ts
│   └── tools/
│       ├── citation-identities.test.ts
│       ├── citation-overflow.test.ts
│       ├── export-fixture.ts
│       ├── export-integrity.test.ts
│       ├── export-vacatio.test.ts
│       ├── italylaw-contract.test.ts
│       ├── legacy-celex.test.ts
│       ├── provision-recovery.test.ts
│       └── track-changes-filter.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
