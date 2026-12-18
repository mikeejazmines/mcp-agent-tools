import { describe, expect, it, vi } from "vitest";
import {
  HttpError,
  HttpTimeoutError,
  NotFoundError,
  parseRetryAfterMs,
  RateLimitError,
  ResilientHttpClient,
  TokenBucketRateLimiter,
} from "../src/http.js";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("parseRetryAfterMs", () => {
  it("parses delta seconds", () => {
    expect(parseRetryAfterMs("3")).toBe(3000);
    expect(parseRetryAfterMs("0.5")).toBe(500);
  });

  it("parses HTTP date headers", () => {
    const now = Date.UTC(2026, 11, 18, 12, 0, 0);
    const future = new Date(now + 4000).toUTCString();
    expect(parseRetryAfterMs(future, now)).toBe(4000);
  });

  it("returns undefined for null or invalid values", () => {
    expect(parseRetryAfterMs(null)).toBeUndefined();
    expect(parseRetryAfterMs("not-a-date")).toBeUndefined();
  });
});

describe("TokenBucketRateLimiter", () => {
  it("allows burst requests immediately and sleeps when exhausted", async () => {
    let now = 1000;
    const sleeps: number[] = [];
    const limiter = new TokenBucketRateLimiter(
      2,
      2,
      async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      () => now,
    );

    await limiter.acquire();
    await limiter.acquire();
    expect(sleeps).toEqual([]);

    await limiter.acquire();
    expect(sleeps).toEqual([500]);
  });

  it("rejects non-positive rate limits", () => {
    expect(() => new TokenBucketRateLimiter(0)).toThrow("requestsPerSecond must be > 0");
  });
});

describe("ResilientHttpClient", () => {
  it("fetches JSON with User-Agent and Accept headers", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true }));
    const client = new ResilientHttpClient({ fetchFn, sleepFn: async () => {} });

    const data = await client.fetchJson<{ ok: boolean }>("https://example.test/pkg");
    expect(data).toEqual({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [, init] = fetchFn.mock.calls[0]!;
    expect(init?.headers).toMatchObject({
      Accept: "application/json",
      "User-Agent": "mcp-agent-tools/0.1.0",
    });
  });

  it("throws NotFoundError on 404 without retrying", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => jsonResponse({ error: "nope" }, 404));
    const client = new ResilientHttpClient({ fetchFn, maxRetries: 2, sleepFn: async () => {} });

    await expect(client.fetchJson("https://example.test/missing")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("retries 429 honoring Retry-After and succeeds", async () => {
    const sleeps: number[] = [];
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}, 429, { "retry-after": "1" }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }, 200));

    const client = new ResilientHttpClient({
      fetchFn,
      maxRetries: 2,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    const res = await client.fetchJson<{ ok: boolean }>("https://example.test/rate");
    expect(res).toEqual({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([1000]);
  });

  it("throws RateLimitError after exhausting retries on 429", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => jsonResponse({}, 429, { "retry-after": "2" }));
    const client = new ResilientHttpClient({ fetchFn, maxRetries: 1, sleepFn: async () => {} });

    await expect(client.fetchJson("https://example.test/rate")).rejects.toBeInstanceOf(
      RateLimitError,
    );
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("retries 503 with exponential backoff", async () => {
    const sleeps: number[] = [];
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}, 503))
      .mockResolvedValueOnce(jsonResponse({}, 503))
      .mockResolvedValueOnce(jsonResponse({ recovered: true }, 200));

    const client = new ResilientHttpClient({
      fetchFn,
      maxRetries: 2,
      baseRetryDelayMs: 100,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    const res = await client.fetchJson<{ recovered: boolean }>("https://example.test/flaky");
    expect(res).toEqual({ recovered: true });
    expect(sleeps).toEqual([100, 200]);
  });

  it("aborts and throws HttpTimeoutError when request exceeds timeoutMs", async () => {
    const fetchFn = vi.fn<typeof fetch>(
      async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          });
        }),
    );

    const client = new ResilientHttpClient({
      fetchFn,
      timeoutMs: 25,
      maxRetries: 0,
      sleepFn: async () => {},
    });

    await expect(client.fetchJson("https://example.test/slow")).rejects.toBeInstanceOf(
      HttpTimeoutError,
    );
  });

  it("throws HttpError immediately on 400", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => jsonResponse({ error: "bad" }, 400));
    const client = new ResilientHttpClient({ fetchFn, maxRetries: 2, sleepFn: async () => {} });

    await expect(client.fetchJson("https://example.test/bad")).rejects.toBeInstanceOf(HttpError);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
