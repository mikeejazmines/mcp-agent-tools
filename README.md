# mcp-agent-tools

[![CI](https://github.com/mikeejazmines/mcp-agent-tools/actions/workflows/ci.yml/badge.svg)](https://github.com/mikeejazmines/mcp-agent-tools/actions/workflows/ci.yml)
[![Node 20+](https://img.shields.io/badge/node-20%2B-green.svg)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A lightweight, read-only **TypeScript MCP server** that gives AI coding agents live package registry and security advisory tools over **npm**, **PyPI**, and **OSV.dev** — with **Zod validation**, **client-side rate limiting**, **timeouts + retries**, and **zero API keys required**.

![mcp-agent-tools demo](assets/demo.gif)

## Why it matters

Coding agents frequently suggest outdated packages, hallucinate version numbers, or add dependencies with known CVEs. This MCP server gives any MCP-compatible client (Claude Desktop, Cursor, Claude Code, Antigravity) four safe, read-only tools to verify packages before recommending or installing them.

## Architecture

```mermaid
flowchart LR
    A[MCP Client<br/>Claude / Cursor / Antigravity] <-- stdio JSON-RPC --> S[McpServer<br/>src/server.ts]
    S --> Z[Zod Input Validation<br/>src/schemas.ts]
    Z --> R[RegistryClient<br/>src/registry.ts]
    R --> H[ResilientHttpClient<br/>src/http.ts<br/>Token-Bucket + Timeout + Retry-After]
    H --> NPM[registry.npmjs.org<br/>api.npmjs.org]
    H --> PYPI[pypi.org]
    H --> OSV[api.osv.dev]
```

## Tools

All four tools are strictly **read-only** (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`).

| Tool | Parameters | Public Data Source | What it returns |
| --- | --- | --- | --- |
| `get_package_info` | `ecosystem` (`npm` \| `pypi`), `name` | `registry.npmjs.org` / `pypi.org` | Latest version, license, description, homepage/repo, dependency count, recent versions |
| `search_packages` | `query`, `limit` (`1–20`, default `5`) | `registry.npmjs.org/-/v1/search` | Matching npm packages with versions, descriptions, and relevance scores |
| `get_download_stats` | `name`, `period` (`last-day` \| `last-week` \| `last-month`) | `api.npmjs.org/downloads` | Download counts and date window |
| `check_vulnerabilities` | `ecosystem` (`npm` \| `pypi`), `name`, `version?` | `api.osv.dev/v1/query` | Known CVEs/GHSAs sorted newest first, severity, summary, and fixed versions |

## Quickstart

### Use in an MCP client (npx)

Once published to npm, add to your MCP client config (Claude Desktop, Cursor, etc.):

```json
{
  "mcpServers": {
    "package-inspector": {
      "command": "npx",
      "args": ["-y", "mcp-agent-tools"]
    }
  }
}
```

### Run from source

```bash
git clone https://github.com/mikeejazmines/mcp-agent-tools.git
cd mcp-agent-tools
npm install
npm run build

# run the live MCP client demo (hits npm + OSV public APIs, no keys needed)
npm run demo

# run offline unit + MCP integration tests
npm test
```

To point your MCP client at a local checkout:

```json
{
  "mcpServers": {
    "package-inspector": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-agent-tools/dist/index.js"]
    }
  }
}
```

## Reliability & Configuration

Every outbound HTTP request passes through `ResilientHttpClient` ([`src/http.ts`](src/http.ts)):
- **Timeouts**: `AbortController` aborts hung requests after `MCP_HTTP_TIMEOUT_MS` (default `10000` ms).
- **Rate limiting**: client-side token-bucket limiter (`MCP_RATE_LIMIT_RPS`, default `10` req/s) prevents bursting public registries.
- **Retries**: retries `429`, `502`, `503`, and `504` up to `MCP_HTTP_MAX_RETRIES` (default `2`) times, honoring upstream `Retry-After` headers (delta-seconds or HTTP-date) with exponential backoff.
- **Graceful MCP errors**: `404`, `429`, timeouts, and Zod validation failures are returned as clean MCP tool errors (`isError: true`) rather than crashing the stdio process.

| Env var | Default | Description |
| --- | ---: | --- |
| `MCP_HTTP_TIMEOUT_MS` | `10000` | Per-request timeout in milliseconds |
| `MCP_RATE_LIMIT_RPS` | `10` | Client-side sustained request rate limit |
| `MCP_HTTP_MAX_RETRIES` | `2` | Retries on `429` / `502` / `503` / `504` |

## Publishing to npm

The package is pre-configured with `bin`, `files`, `engines`, and `prepublishOnly` (which runs typecheck, tests, and build):

```bash
npm login
npm publish --access public
```

Or tag a GitHub Release after adding an `NPM_TOKEN` repository secret to trigger [`.github/workflows/publish.yml`](.github/workflows/publish.yml).

## Contributing & AI-assisted development

This repository is structured to be easy for both humans and coding agents to work in.
See [`AGENTS.md`](AGENTS.md) for the repo map, invariants, how to add a new tool, and the verification checklist.

## License

[MIT](LICENSE)
