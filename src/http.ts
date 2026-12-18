/**
 * Resilient HTTP client with per-request timeouts, client-side token-bucket
 * rate limiting, and Retry-After / exponential backoff for 429 & 5xx responses.
 */

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly url?: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export class HttpTimeoutError extends HttpError {
  constructor(url: string, timeoutMs: number) {
    super(`Request to ${url} timed out after ${timeoutMs}ms`, undefined, url);
    this.name = "HttpTimeoutError";
  }
}

export class RateLimitError extends HttpError {
  constructor(
    url: string,
    public readonly retryAfterMs?: number,
  ) {
    const suffix = retryAfterMs ? ` (retry after ${Math.ceil(retryAfterMs / 1000)}s)` : "";
    super(`Rate limited by upstream API at ${url}${suffix}`, 429, url);
    this.name = "RateLimitError";
  }
}

export class NotFoundError extends HttpError {
  constructor(url: string) {
    super(`Resource not found at ${url}`, 404, url);
    this.name = "NotFoundError";
  }
}

export interface HttpClientOptions {
  /** Per-request timeout in milliseconds (default: 10000). */
  timeoutMs?: number;
  /** Maximum retries on 429 / 502 / 503 / 504 (default: 2). */
  maxRetries?: number;
  /** Base backoff delay in milliseconds (default: 300). */
  baseRetryDelayMs?: number;
  /** Cap on any single retry delay in milliseconds (default: 5000). */
  maxRetryDelayMs?: number;
  /** Client-side sustained rate limit in requests per second (default: 10). */
  requestsPerSecond?: number;
  /** Maximum burst size for the token bucket (default: equal to requestsPerSecond). */
  burst?: number;
  /** User-Agent header sent with every request. */
  userAgent?: string;
  /** Injectable fetch implementation (defaults to global fetch). */
  fetchFn?: typeof fetch;
  /** Injectable sleep implementation (for deterministic tests). */
  sleepFn?: (ms: number) => Promise<void>;
  /** Injectable clock (for deterministic tests). */
  nowFn?: () => number;
}

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Simple token-bucket rate limiter to avoid hammering public APIs.
 */
export class TokenBucketRateLimiter {
  private tokens: number;
  private lastRefillMs: number;
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;

  constructor(
    requestsPerSecond: number,
    burst?: number,
    sleepFn: (ms: number) => Promise<void> = defaultSleep,
    nowFn: () => number = Date.now,
  ) {
    if (requestsPerSecond <= 0) {
      throw new Error("requestsPerSecond must be > 0");
    }
    this.capacity = Math.max(1, burst ?? requestsPerSecond);
    this.tokens = this.capacity;
    this.refillPerMs = requestsPerSecond / 1000;
    this.sleepFn = sleepFn;
    this.nowFn = nowFn;
    this.lastRefillMs = this.nowFn();
  }

  private refill(): void {
    const now = this.nowFn();
    const elapsed = Math.max(0, now - this.lastRefillMs);
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
    this.lastRefillMs = now;
  }

  async acquire(): Promise<void> {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return;
    }
    const waitMs = Math.ceil((1 - this.tokens) / this.refillPerMs);
    await this.sleepFn(waitMs);
    this.tokens = 0;
    this.lastRefillMs = this.nowFn();
  }
}

/**
 * Parse an HTTP Retry-After header (seconds or HTTP date) into milliseconds.
 */
export function parseRetryAfterMs(header: string | null, nowMs: number = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }
  return undefined;
}

export class ResilientHttpClient {
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly userAgent: string;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;
  private readonly limiter: TokenBucketRateLimiter;

  constructor(options: HttpClientOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 300;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 5_000;
    this.userAgent = options.userAgent ?? "mcp-agent-tools/0.1.0";
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.nowFn = options.nowFn ?? Date.now;
    this.limiter = new TokenBucketRateLimiter(
      options.requestsPerSecond ?? 10,
      options.burst,
      this.sleepFn,
      this.nowFn,
    );
  }

  async fetchJson<T>(
    url: string,
    init: { method?: "GET" | "POST"; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<T> {
    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.limiter.acquire();

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const headers: Record<string, string> = {
          Accept: "application/json",
          "User-Agent": this.userAgent,
          ...init.headers,
        };
        const method = init.method ?? "GET";
        let body: string | undefined;
        if (init.body !== undefined) {
          headers["Content-Type"] = "application/json";
          body = JSON.stringify(init.body);
        }

        const response = await this.fetchFn(url, {
          method,
          headers,
          body,
          signal: controller.signal,
        });

        if (response.status === 404) {
          throw new NotFoundError(url);
        }

        if (RETRYABLE_STATUSES.has(response.status)) {
          const retryAfterMs = parseRetryAfterMs(
            response.headers.get("retry-after"),
            this.nowFn(),
          );
          const error =
            response.status === 429
              ? new RateLimitError(url, retryAfterMs)
              : new HttpError(`Upstream HTTP ${response.status} from ${url}`, response.status, url);

          if (attempt < this.maxRetries) {
            const backoff = this.baseRetryDelayMs * 2 ** attempt;
            const delayMs = Math.min(this.maxRetryDelayMs, retryAfterMs ?? backoff);
            await this.sleepFn(delayMs);
            lastError = error;
            continue;
          }
          throw error;
        }

        if (!response.ok) {
          throw new HttpError(
            `Upstream HTTP ${response.status} ${response.statusText} from ${url}`,
            response.status,
            url,
          );
        }

        return (await response.json()) as T;
      } catch (err) {
        if (err instanceof HttpError) {
          throw err;
        }
        if (err instanceof Error && err.name === "AbortError") {
          const timeoutErr = new HttpTimeoutError(url, this.timeoutMs);
          if (attempt < this.maxRetries) {
            await this.sleepFn(Math.min(this.maxRetryDelayMs, this.baseRetryDelayMs * 2 ** attempt));
            lastError = timeoutErr;
            continue;
          }
          throw timeoutErr;
        }
        const wrapped = new HttpError(
          `Network error fetching ${url}: ${err instanceof Error ? err.message : String(err)}`,
          undefined,
          url,
        );
        if (attempt < this.maxRetries) {
          await this.sleepFn(Math.min(this.maxRetryDelayMs, this.baseRetryDelayMs * 2 ** attempt));
          lastError = wrapped;
          continue;
        }
        throw wrapped;
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new HttpError(`Request failed for ${url}`, undefined, url);
  }
}
