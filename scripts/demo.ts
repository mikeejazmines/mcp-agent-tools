/**
 * Live demo: connects an MCP Client to mcp-agent-tools over InMemoryTransport
 * and exercises the read-only package & vulnerability tools against public APIs.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

async function main(): Promise<void> {
  const server = createServer();
  const client = new Client({ name: "mcp-agent-tools-demo", version: "0.1.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const { tools } = await client.listTools();
  console.log(`Connected to mcp-agent-tools (${tools.length} read-only tools):`);
  for (const t of tools) {
    console.log(`  - ${t.name}: ${t.title ?? t.description}`);
  }

  console.log("\n> callTool get_package_info { ecosystem: 'npm', name: 'zod' }");
  const pkg = await client.callTool({
    name: "get_package_info",
    arguments: { ecosystem: "npm", name: "zod" },
  });
  console.log((pkg.content as Array<{ text: string }>)[0]!.text);

  console.log("\n> callTool get_download_stats { name: 'zod', period: 'last-week' }");
  const stats = await client.callTool({
    name: "get_download_stats",
    arguments: { name: "zod", period: "last-week" },
  });
  console.log((stats.content as Array<{ text: string }>)[0]!.text);

  console.log("\n> callTool check_vulnerabilities { ecosystem: 'npm', name: 'lodash', version: '4.17.20' }");
  const vulns = await client.callTool({
    name: "check_vulnerabilities",
    arguments: { ecosystem: "npm", name: "lodash", version: "4.17.20" },
  });
  const parsed = JSON.parse((vulns.content as Array<{ text: string }>)[0]!.text) as {
    vulnerabilityCount: number;
    vulnerabilities: Array<{ id: string; severity: string | null; summary: string; fixedIn: string[] }>;
  };
  console.log(
    JSON.stringify(
      {
        vulnerabilityCount: parsed.vulnerabilityCount,
        sample: parsed.vulnerabilities.slice(0, 2).map((v) => ({
          id: v.id,
          severity: v.severity,
          summary: v.summary,
          fixedIn: v.fixedIn,
        })),
      },
      null,
      2,
    ),
  );

  await client.close();
  await server.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
