import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HttpError, HttpTimeoutError, NotFoundError, RateLimitError } from "./http.js";
import { RegistryClient } from "./registry.js";
import {
  CheckVulnerabilitiesShape,
  GetDownloadStatsShape,
  GetPackageInfoShape,
  SearchPackagesShape,
} from "./schemas.js";

export const SERVER_NAME = "mcp-agent-tools";
export const SERVER_VERSION = "0.1.0";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

function okResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err: unknown) {
  let message: string;
  if (err instanceof NotFoundError) {
    message = `Not found: ${err.message}`;
  } else if (err instanceof RateLimitError) {
    message = `Rate limited: ${err.message}`;
  } else if (err instanceof HttpTimeoutError) {
    message = `Timeout: ${err.message}`;
  } else if (err instanceof HttpError) {
    message = `Upstream API error: ${err.message}`;
  } else if (err instanceof Error) {
    message = `Unexpected error: ${err.message}`;
  } else {
    message = `Unexpected error: ${String(err)}`;
  }

  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

export interface CreateServerOptions {
  registry?: RegistryClient;
}

export function createServer(options: CreateServerOptions = {}): McpServer {
  const registry = options.registry ?? new RegistryClient();
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.registerTool(
    "get_package_info",
    {
      title: "Get Package Info",
      description:
        "Fetch metadata for an npm or PyPI package: latest version, license, description, repository, dependency count, and recent versions.",
      inputSchema: GetPackageInfoShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        return okResult(await registry.getPackageInfo(args));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "search_packages",
    {
      title: "Search npm Packages",
      description:
        "Search the npm registry by keyword and return matching packages with versions, descriptions, and registry relevance scores.",
      inputSchema: SearchPackagesShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        return okResult(await registry.searchPackages(args));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "get_download_stats",
    {
      title: "Get npm Download Stats",
      description:
        "Fetch npm package download counts over last-day, last-week, or last-month to gauge adoption.",
      inputSchema: GetDownloadStatsShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        return okResult(await registry.getDownloadStats(args));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "check_vulnerabilities",
    {
      title: "Check Package Vulnerabilities (OSV)",
      description:
        "Query the Open Source Vulnerabilities (OSV.dev) database for known security advisories affecting an npm or PyPI package (and optional version).",
      inputSchema: CheckVulnerabilitiesShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        return okResult(await registry.checkVulnerabilities(args));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
