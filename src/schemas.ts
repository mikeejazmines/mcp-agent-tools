import { z } from "zod";

export const EcosystemSchema = z
  .enum(["npm", "pypi"])
  .describe("Package registry ecosystem: 'npm' or 'pypi'.");

export const PackageNameSchema = z
  .string()
  .trim()
  .min(1, "Package name cannot be empty")
  .max(214, "Package name is too long")
  .regex(
    /^(?:@[a-z0-9._-]+\/)?[a-zA-Z0-9._-]+$/,
    "Invalid package name (expected e.g. 'zod', '@modelcontextprotocol/sdk', or 'fastapi')",
  )
  .describe("Package name (e.g. 'zod', '@modelcontextprotocol/sdk', or 'fastapi').");

export const GetPackageInfoShape = {
  ecosystem: EcosystemSchema,
  name: PackageNameSchema,
};
export const GetPackageInfoInputSchema = z.object(GetPackageInfoShape);
export type GetPackageInfoInput = z.infer<typeof GetPackageInfoInputSchema>;

export const SearchPackagesShape = {
  query: z
    .string()
    .trim()
    .min(1, "Search query cannot be empty")
    .max(200, "Search query is too long")
    .describe("Search query for npm packages (e.g. 'mcp server', 'schema validation')."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(5)
    .describe("Maximum number of search results to return (1-20, default 5)."),
};
export const SearchPackagesInputSchema = z.object(SearchPackagesShape);
export type SearchPackagesInput = z.infer<typeof SearchPackagesInputSchema>;

export const DownloadPeriodSchema = z
  .enum(["last-day", "last-week", "last-month"])
  .default("last-week")
  .describe("Time window for npm download counts.");

export const GetDownloadStatsShape = {
  name: PackageNameSchema,
  period: DownloadPeriodSchema,
};
export const GetDownloadStatsInputSchema = z.object(GetDownloadStatsShape);
export type GetDownloadStatsInput = z.infer<typeof GetDownloadStatsInputSchema>;

export const CheckVulnerabilitiesShape = {
  ecosystem: EcosystemSchema,
  name: PackageNameSchema,
  version: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Optional exact version to check (e.g. '4.17.20'). Omit to list all known advisories."),
};
export const CheckVulnerabilitiesInputSchema = z.object(CheckVulnerabilitiesShape);
export type CheckVulnerabilitiesInput = z.infer<typeof CheckVulnerabilitiesInputSchema>;
