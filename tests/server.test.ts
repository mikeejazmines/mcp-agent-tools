import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { HttpTimeoutError, NotFoundError, RateLimitError, ResilientHttpClient } from "../src/http.js";
import { RegistryClient } from "../src/registry.js";
import { createServer } from "../src/server.js";

async function connectTestClient(registry: RegistryClient): Promise<{
  client: Client;
  close: () => Promise<void>;
}> {
  const server = createServer({ registry });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe("MCP Server integration", () => {
  it("registers all 4 read-only tools", async () => {
    const registry = new RegistryClient(
      new ResilientHttpClient({ fetchFn: vi.fn<typeof fetch>() }),
    );
    const { client, close } = await connectTestClient(registry);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      expect(names).toEqual([
        "check_vulnerabilities",
        "get_download_stats",
        "get_package_info",
        "search_packages",
      ]);
      for (const tool of tools) {
        expect(tool.annotations?.readOnlyHint).toBe(true);
        expect(tool.annotations?.destructiveHint).toBe(false);
      }
    } finally {
      await close();
    }
  });

  it("executes tools end-to-end and returns JSON text", async () => {
    const fetchFn = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/downloads/point/")) {
        return new Response(
          JSON.stringify({ package: "zod", downloads: 123456, start: "2026-12-10", end: "2026-12-17" }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const registry = new RegistryClient(new ResilientHttpClient({ fetchFn }));
    const { client, close } = await connectTestClient(registry);
    try {
      const result = await client.callTool({
        name: "get_download_stats",
        arguments: { name: "zod", period: "last-week" },
      });
      expect(result.isError).toBeFalsy();
      const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
      expect(JSON.parse(text)).toMatchObject({ package: "zod", downloads: 123456 });
    } finally {
      await close();
    }
  });

  it("rejects invalid inputs via Zod validation", async () => {
    const registry = new RegistryClient(
      new ResilientHttpClient({ fetchFn: vi.fn<typeof fetch>() }),
    );
    const { client, close } = await connectTestClient(registry);
    try {
      const result = await client.callTool({
        name: "get_package_info",
        arguments: { ecosystem: "npm", name: "../etc/passwd" },
      });
      expect(result.isError).toBe(true);
    } finally {
      await close();
    }
  });

  it("formats NotFound, RateLimit, and Timeout errors cleanly as MCP tool errors", async () => {
    const registry = new RegistryClient(
      new ResilientHttpClient({ fetchFn: vi.fn<typeof fetch>() }),
    );
    vi.spyOn(registry, "getPackageInfo").mockRejectedValueOnce(new NotFoundError("https://registry.npmjs.org/nope"));
    vi.spyOn(registry, "searchPackages").mockRejectedValueOnce(new RateLimitError("https://registry.npmjs.org", 5000));
    vi.spyOn(registry, "checkVulnerabilities").mockRejectedValueOnce(new HttpTimeoutError("https://api.osv.dev", 10000));

    const { client, close } = await connectTestClient(registry);
    try {
      const r1 = await client.callTool({
        name: "get_package_info",
        arguments: { ecosystem: "npm", name: "nope" },
      });
      expect(r1.isError).toBe(true);
      expect((r1.content as Array<{ text: string }>)[0]!.text).toContain("Not found");

      const r2 = await client.callTool({
        name: "search_packages",
        arguments: { query: "mcp" },
      });
      expect(r2.isError).toBe(true);
      expect((r2.content as Array<{ text: string }>)[0]!.text).toContain("Rate limited");

      const r3 = await client.callTool({
        name: "check_vulnerabilities",
        arguments: { ecosystem: "npm", name: "zod" },
      });
      expect(r3.isError).toBe(true);
      expect((r3.content as Array<{ text: string }>)[0]!.text).toContain("Timeout");
    } finally {
      await close();
    }
  });
});
