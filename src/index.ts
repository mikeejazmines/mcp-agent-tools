#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ResilientHttpClient } from "./http.js";
import { RegistryClient } from "./registry.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

function envNumber(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function main(): Promise<void> {
  const http = new ResilientHttpClient({
    timeoutMs: envNumber("MCP_HTTP_TIMEOUT_MS", 10_000),
    requestsPerSecond: envNumber("MCP_RATE_LIMIT_RPS", 10),
    maxRetries: Math.floor(envNumber("MCP_HTTP_MAX_RETRIES", 2)),
  });

  const server = createServer({ registry: new RegistryClient(http) });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`${SERVER_NAME} v${SERVER_VERSION} running on stdio`);
}

main().catch((err) => {
  console.error("Fatal error starting MCP server:", err);
  process.exit(1);
});
