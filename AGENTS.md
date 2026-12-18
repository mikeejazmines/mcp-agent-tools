# AGENTS.md

Guide for AI coding agents (and humans) working on **mcp-agent-tools**.

## What this repo is

A small, read-only TypeScript MCP server over public package registries and security feeds (**npm**, **PyPI**, **OSV.dev**), built with `@modelcontextprotocol/sdk` and `zod`.

## Core invariants (do not break)

1. **Read-only tools only.** Every registered tool must set `readOnlyHint: true` and `destructiveHint: false`. Never add tools that mutate files, execute shell commands, or write to remote APIs.
2. **Never write to `stdout` in server code.** `stdout` is strictly reserved for MCP stdio JSON-RPC frames. All logs must go to `console.error` (`stderr`).
3. **Zero required API keys.** All tools must work out of the box against public, unauthenticated endpoints.
4. **Offline, deterministic tests.** Unit and integration tests in `tests/` must never hit the network; inject a mocked `fetchFn` and `sleepFn` into `ResilientHttpClient`.
5. **Validate every tool input with Zod.** Reject malformed package names (e.g. path traversal) before constructing upstream URLs, and always URL-encode path segments.
6. **Return structured MCP errors, never crash.** Catch `HttpError` / `NotFoundError` / `RateLimitError` / `HttpTimeoutError` inside tool handlers and return `{ isError: true, content: [...] }`.
7. **Keep dependencies minimal.** Runtime deps are only `@modelcontextprotocol/sdk` and `zod` (use Node 20+ built-in `fetch` and `AbortController`).

## Repository map

| Path | Role |
| --- | --- |
| `src/index.ts` | CLI entrypoint (`#!/usr/bin/env node`), reads env config, connects `StdioServerTransport` |
| `src/server.ts` | `createServer()` — registers MCP tools, annotations, and error formatting |
| `src/schemas.ts` | Zod input shapes, schemas, and inferred TypeScript types |
| `src/registry.ts` | `RegistryClient` — npm, PyPI, and OSV.dev API calls and response normalization |
| `src/http.ts` | `ResilientHttpClient`, `TokenBucketRateLimiter`, timeouts, `Retry-After` & backoff |
| `scripts/demo.ts` | Runnable end-to-end demo (`npm run demo`) hitting live public APIs |
| `tests/http.test.ts` | Unit tests for timeouts, 429/503 retries, `Retry-After`, and rate limiting |
| `tests/registry.test.ts` | Unit tests for npm, PyPI, and OSV normalization & URL encoding |
| `tests/server.test.ts` | End-to-end MCP Client <-> Server tests via `InMemoryTransport` |
| `assets/demo.gif` | Terminal demo GIF embedded in `README.md` |
| `.github/workflows/ci.yml` | CI matrix (Node 20 & 22): typecheck, test, build, `npm pack --dry-run` |

## Common tasks

### Add a new read-only tool
1. Add the Zod input shape and inferred type in `src/schemas.ts`.
2. Add the normalized API method in `src/registry.ts` (using `this.http.fetchJson(...)`).
3. Register the tool in `src/server.ts` with `READ_ONLY_ANNOTATIONS` and `try { return okResult(...); } catch (err) { return errorResult(err); }`.
4. Add offline unit tests in `tests/registry.test.ts` and an end-to-end test in `tests/server.test.ts`.
5. Document the tool in `README.md`.

### Adjust HTTP resilience defaults
- Defaults live in `ResilientHttpClient` (`src/http.ts`) and env overrides in `src/index.ts`.
- Keep `README.md` env var table in sync.

## Verification checklist

Run all of these before finishing any change:

```bash
npm run typecheck
npm run test:cov
npm run build
npm pack --dry-run
```
