import { ResilientHttpClient } from "./http.js";
import type {
  CheckVulnerabilitiesInput,
  GetDownloadStatsInput,
  GetPackageInfoInput,
  SearchPackagesInput,
} from "./schemas.js";

export interface PackageInfo {
  ecosystem: "npm" | "pypi";
  name: string;
  latestVersion: string;
  description: string;
  license: string | null;
  homepage: string | null;
  repository: string | null;
  dependenciesCount: number;
  lastPublished: string | null;
  recentVersions: string[];
  registryUrl: string;
}

export interface SearchPackagesResult {
  query: string;
  total: number;
  results: Array<{
    name: string;
    version: string;
    description: string;
    score: number;
    date: string | null;
    npmUrl: string;
  }>;
}

export interface DownloadStats {
  package: string;
  period: "last-day" | "last-week" | "last-month";
  downloads: number;
  start: string;
  end: string;
}

export interface VulnerabilitySummary {
  id: string;
  aliases: string[];
  summary: string;
  severity: string | null;
  published: string | null;
  fixedIn: string[];
  referenceUrl: string | null;
}

export interface VulnerabilityReport {
  ecosystem: "npm" | "pypi";
  package: string;
  version: string | null;
  vulnerabilityCount: number;
  vulnerabilities: VulnerabilitySummary[];
}

// --- Upstream response shapes (subset of fields we read) ---

interface NpmRegistryResponse {
  name: string;
  description?: string;
  license?: string | { type?: string };
  homepage?: string;
  repository?: string | { url?: string };
  "dist-tags"?: Record<string, string>;
  versions?: Record<string, { dependencies?: Record<string, string>; license?: string | { type?: string } }>;
  time?: Record<string, string>;
}

interface PypiResponse {
  info: {
    name: string;
    version: string;
    summary?: string;
    license?: string;
    home_page?: string;
    project_urls?: Record<string, string> | null;
    requires_dist?: string[] | null;
  };
  releases?: Record<string, Array<{ upload_time_iso_8601?: string }>>;
}

interface NpmSearchResponse {
  total: number;
  objects: Array<{
    package: {
      name: string;
      version: string;
      description?: string;
      date?: string;
      links?: { npm?: string };
    };
    score?: { final?: number };
  }>;
}

interface NpmDownloadsResponse {
  package: string;
  downloads: number;
  start: string;
  end: string;
}

interface OsvResponse {
  vulns?: Array<{
    id: string;
    aliases?: string[];
    summary?: string;
    details?: string;
    published?: string;
    database_specific?: { severity?: string };
    severity?: Array<{ type?: string; score?: string }>;
    affected?: Array<{
      ranges?: Array<{ events?: Array<{ fixed?: string }> }>;
    }>;
    references?: Array<{ type?: string; url?: string }>;
  }>;
}

function normalizeLicense(raw: string | { type?: string } | undefined | null): string | null {
  if (!raw) return null;
  const text = typeof raw === "string" ? raw : raw.type;
  const trimmed = text?.trim();
  return trimmed ? trimmed.slice(0, 120) : null;
}

function normalizeRepoUrl(raw: string | { url?: string } | undefined | null): string | null {
  const url = typeof raw === "string" ? raw : raw?.url;
  if (!url) return null;
  return url.replace(/^git\+/, "").replace(/\.git$/, "");
}

function encodeNpmPackage(name: string): string {
  // Scoped packages like @org/pkg must encode the slash as %2F for registry.npmjs.org
  return encodeURIComponent(name).replace(/^%40/, "@");
}

export class RegistryClient {
  constructor(private readonly http: ResilientHttpClient = new ResilientHttpClient()) {}

  async getPackageInfo(input: GetPackageInfoInput): Promise<PackageInfo> {
    if (input.ecosystem === "npm") {
      return this.getNpmPackageInfo(input.name);
    }
    return this.getPypiPackageInfo(input.name);
  }

  private async getNpmPackageInfo(name: string): Promise<PackageInfo> {
    const url = `https://registry.npmjs.org/${encodeNpmPackage(name)}`;
    const data = await this.http.fetchJson<NpmRegistryResponse>(url);
    const latestVersion = data["dist-tags"]?.latest ?? Object.keys(data.versions ?? {}).at(-1) ?? "unknown";
    const latestMeta = data.versions?.[latestVersion];
    const allVersions = Object.keys(data.versions ?? {});

    return {
      ecosystem: "npm",
      name: data.name,
      latestVersion,
      description: data.description?.trim() ?? "",
      license: normalizeLicense(latestMeta?.license ?? data.license),
      homepage: data.homepage ?? null,
      repository: normalizeRepoUrl(data.repository),
      dependenciesCount: Object.keys(latestMeta?.dependencies ?? {}).length,
      lastPublished: data.time?.[latestVersion] ?? data.time?.modified ?? null,
      recentVersions: allVersions.slice(-5).reverse(),
      registryUrl: `https://www.npmjs.com/package/${data.name}`,
    };
  }

  private async getPypiPackageInfo(name: string): Promise<PackageInfo> {
    const url = `https://pypi.org/pypi/${encodeURIComponent(name)}/json`;
    const data = await this.http.fetchJson<PypiResponse>(url);
    const info = data.info;
    const projectUrls = info.project_urls ?? {};
    const repoUrl =
      projectUrls.Repository ??
      projectUrls.Source ??
      projectUrls["Source Code"] ??
      projectUrls.GitHub ??
      null;
    const homepage = info.home_page || projectUrls.Homepage || null;
    const versions = Object.keys(data.releases ?? {});
    const latestFiles = data.releases?.[info.version] ?? [];
    const lastPublished = latestFiles.at(-1)?.upload_time_iso_8601 ?? null;

    return {
      ecosystem: "pypi",
      name: info.name,
      latestVersion: info.version,
      description: info.summary?.trim() ?? "",
      license: normalizeLicense(info.license),
      homepage,
      repository: repoUrl,
      dependenciesCount: info.requires_dist?.length ?? 0,
      lastPublished,
      recentVersions: versions.slice(-5).reverse(),
      registryUrl: `https://pypi.org/project/${info.name}/`,
    };
  }

  async searchPackages(input: SearchPackagesInput): Promise<SearchPackagesResult> {
    const params = new URLSearchParams({
      text: input.query,
      size: String(input.limit),
    });
    const url = `https://registry.npmjs.org/-/v1/search?${params.toString()}`;
    const data = await this.http.fetchJson<NpmSearchResponse>(url);

    return {
      query: input.query,
      total: data.total,
      results: data.objects.map((obj) => ({
        name: obj.package.name,
        version: obj.package.version,
        description: obj.package.description?.trim() ?? "",
        score: Number((obj.score?.final ?? 0).toFixed(3)),
        date: obj.package.date ?? null,
        npmUrl: obj.package.links?.npm ?? `https://www.npmjs.com/package/${obj.package.name}`,
      })),
    };
  }

  async getDownloadStats(input: GetDownloadStatsInput): Promise<DownloadStats> {
    const url = `https://api.npmjs.org/downloads/point/${input.period}/${encodeURIComponent(input.name)}`;
    const data = await this.http.fetchJson<NpmDownloadsResponse>(url);
    return {
      package: data.package,
      period: input.period,
      downloads: data.downloads,
      start: data.start,
      end: data.end,
    };
  }

  async checkVulnerabilities(input: CheckVulnerabilitiesInput): Promise<VulnerabilityReport> {
    const osvEcosystem = input.ecosystem === "npm" ? "npm" : "PyPI";
    const payload: Record<string, unknown> = {
      package: { name: input.name, ecosystem: osvEcosystem },
    };
    if (input.version) {
      payload.version = input.version;
    }

    const data = await this.http.fetchJson<OsvResponse>("https://api.osv.dev/v1/query", {
      method: "POST",
      body: payload,
    });

    const vulns = (data.vulns ?? [])
      .map((v): VulnerabilitySummary => {
        const fixedSet = new Set<string>();
        for (const aff of v.affected ?? []) {
          for (const range of aff.ranges ?? []) {
            for (const ev of range.events ?? []) {
              if (ev.fixed) fixedSet.add(ev.fixed);
            }
          }
        }
        const advisoryRef =
          v.references?.find((r) => r.type === "ADVISORY")?.url ?? v.references?.[0]?.url ?? null;
        return {
          id: v.id,
          aliases: v.aliases ?? [],
          summary: (v.summary ?? v.details ?? "No summary provided").trim().slice(0, 240),
          severity: v.database_specific?.severity ?? v.severity?.[0]?.score ?? null,
          published: v.published ?? null,
          fixedIn: [...fixedSet].slice(0, 5),
          referenceUrl: advisoryRef,
        };
      })
      .sort((a, b) => (b.published ?? "").localeCompare(a.published ?? ""));

    return {
      ecosystem: input.ecosystem,
      package: input.name,
      version: input.version ?? null,
      vulnerabilityCount: vulns.length,
      vulnerabilities: vulns.slice(0, 20),
    };
  }
}
