import { describe, expect, it, vi } from "vitest";
import { ResilientHttpClient } from "../src/http.js";
import { RegistryClient } from "../src/registry.js";

function makeClient(handler: (url: string, init?: RequestInit) => unknown): RegistryClient {
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const payload = handler(url, init);
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return new RegistryClient(new ResilientHttpClient({ fetchFn, sleepFn: async () => {} }));
}

describe("RegistryClient", () => {
  it("fetches and normalizes scoped npm package info", async () => {
    let seenUrl = "";
    const registry = makeClient((url) => {
      seenUrl = url;
      return {
        name: "@modelcontextprotocol/sdk",
        description: "MCP TypeScript SDK",
        license: "MIT",
        homepage: "https://modelcontextprotocol.io",
        repository: { url: "git+https://github.com/modelcontextprotocol/typescript-sdk.git" },
        "dist-tags": { latest: "1.32.3" },
        versions: {
          "1.30.0": {},
          "1.31.0": {},
          "1.32.3": { dependencies: { zod: "^4.0.0", express: "^5.0.0" } },
        },
        time: { "1.32.3": "2026-12-01T00:00:00.000Z" },
      };
    });

    const info = await registry.getPackageInfo({
      ecosystem: "npm",
      name: "@modelcontextprotocol/sdk",
    });

    expect(seenUrl).toBe("https://registry.npmjs.org/@modelcontextprotocol%2Fsdk");
    expect(info).toEqual({
      ecosystem: "npm",
      name: "@modelcontextprotocol/sdk",
      latestVersion: "1.32.3",
      description: "MCP TypeScript SDK",
      license: "MIT",
      homepage: "https://modelcontextprotocol.io",
      repository: "https://github.com/modelcontextprotocol/typescript-sdk",
      dependenciesCount: 2,
      lastPublished: "2026-12-01T00:00:00.000Z",
      recentVersions: ["1.32.3", "1.31.0", "1.30.0"],
      registryUrl: "https://www.npmjs.com/package/@modelcontextprotocol/sdk",
    });
  });

  it("fetches and normalizes PyPI package info", async () => {
    const registry = makeClient(() => ({
      info: {
        name: "fastapi",
        version: "0.115.0",
        summary: "FastAPI framework",
        license: "MIT",
        project_urls: {
          Homepage: "https://fastapi.tiangolo.com",
          Repository: "https://github.com/fastapi/fastapi",
        },
        requires_dist: ["starlette>=0.40.0", "pydantic>=2.0.0"],
      },
      releases: {
        "0.114.0": [{ upload_time_iso_8601: "2026-10-01T00:00:00Z" }],
        "0.115.0": [{ upload_time_iso_8601: "2026-11-15T00:00:00Z" }],
      },
    }));

    const info = await registry.getPackageInfo({ ecosystem: "pypi", name: "fastapi" });
    expect(info.ecosystem).toBe("pypi");
    expect(info.latestVersion).toBe("0.115.0");
    expect(info.repository).toBe("https://github.com/fastapi/fastapi");
    expect(info.dependenciesCount).toBe(2);
    expect(info.recentVersions).toEqual(["0.115.0", "0.114.0"]);
  });

  it("searches npm packages with query and limit", async () => {
    let seenUrl = "";
    const registry = makeClient((url) => {
      seenUrl = url;
      return {
        total: 42,
        objects: [
          {
            package: {
              name: "zod",
              version: "4.6.7",
              description: "TypeScript-first schema validation",
              date: "2026-12-01T00:00:00.000Z",
              links: { npm: "https://www.npmjs.com/package/zod" },
            },
            score: { final: 0.94123 },
          },
        ],
      };
    });

    const res = await registry.searchPackages({ query: "schema validation", limit: 3 });
    expect(seenUrl).toBe("https://registry.npmjs.org/-/v1/search?text=schema+validation&size=3");
    expect(res.total).toBe(42);
    expect(res.results[0]).toMatchObject({ name: "zod", score: 0.941 });
  });

  it("fetches npm download stats", async () => {
    const registry = makeClient(() => ({
      package: "zod",
      downloads: 18_500_000,
      start: "2026-12-10",
      end: "2026-12-17",
    }));

    const stats = await registry.getDownloadStats({ name: "zod", period: "last-week" });
    expect(stats).toEqual({
      package: "zod",
      period: "last-week",
      downloads: 18_500_000,
      start: "2026-12-10",
      end: "2026-12-17",
    });
  });

  it("queries OSV for vulnerabilities and sorts newest first", async () => {
    let seenBody: unknown;
    const registry = makeClient((_url, init) => {
      seenBody = JSON.parse(String(init?.body ?? "{}"));
      return {
        vulns: [
          {
            id: "GHSA-old",
            aliases: ["CVE-2020-0001"],
            summary: "Older issue",
            published: "2020-01-01T00:00:00Z",
            database_specific: { severity: "MODERATE" },
            affected: [{ ranges: [{ events: [{ fixed: "4.17.21" }] }] }],
            references: [{ type: "ADVISORY", url: "https://github.com/advisories/GHSA-old" }],
          },
          {
            id: "GHSA-new",
            aliases: ["CVE-2025-9999"],
            summary: "Newer issue",
            published: "2025-06-01T00:00:00Z",
            database_specific: { severity: "HIGH" },
            affected: [{ ranges: [{ events: [{ fixed: "4.17.22" }] }] }],
          },
        ],
      };
    });

    const report = await registry.checkVulnerabilities({
      ecosystem: "npm",
      name: "lodash",
      version: "4.17.20",
    });

    expect(seenBody).toEqual({
      package: { name: "lodash", ecosystem: "npm" },
      version: "4.17.20",
    });
    expect(report.vulnerabilityCount).toBe(2);
    expect(report.vulnerabilities.map((v) => v.id)).toEqual(["GHSA-new", "GHSA-old"]);
    expect(report.vulnerabilities[1]?.fixedIn).toEqual(["4.17.21"]);
  });

  it("maps pypi ecosystem to PyPI for OSV and handles zero advisories", async () => {
    let seenBody: unknown;
    const registry = makeClient((_url, init) => {
      seenBody = JSON.parse(String(init?.body ?? "{}"));
      return {};
    });

    const report = await registry.checkVulnerabilities({ ecosystem: "pypi", name: "httpx" });
    expect(seenBody).toEqual({ package: { name: "httpx", ecosystem: "PyPI" } });
    expect(report.vulnerabilityCount).toBe(0);
    expect(report.vulnerabilities).toEqual([]);
  });
});
