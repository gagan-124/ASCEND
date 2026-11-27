/**
 * Centralized, dependency-free Gemini API client for Supabase Edge Functions (Deno 2) & Node.js.
 * Implements native fetch with system instructions, structured JSON schemas, bounded timeouts,
 * safe logging, and controlled retries on transient errors (429, 503, 500, network timeouts).
 */

export type GeminiThinkingLevel = "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";

export interface GeminiClientConfig {
  apiKey?: string;
  model?: string;
  thinkingLevel?: GeminiThinkingLevel;
  baseUrl?: string;
  defaultTimeoutMs?: number;
  maxRetries?: number;
  fetchFn?: typeof fetch;
}

export interface GenerateStructuredOptions<T> {
  prompt: string;
  systemInstruction?: string;
  responseSchema?: Record<string, unknown>;
  validator?: (data: unknown) => { success: boolean; data?: T; errors?: string[] };
  temperature?: number;
  thinkingLevel?: GeminiThinkingLevel;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface GeminiResponse<T> {
  success: boolean;
  data?: T;
  rawJson?: unknown;
  model: string;
  httpStatus?: number;
  latencyMs: number;
  attempts: number;
  error?: {
    code: string;
    message: string;
    status?: number;
    retryable?: boolean;
    retryAfterSeconds?: number;
    details?: string;
  };
}

function getRuntimeEnv(key: string): string | undefined {
  const runtime = globalThis as {
    Deno?: { env?: { get?: (k: string) => string | undefined } };
    process?: { env?: Record<string, string | undefined> };
  };
  if (typeof runtime.Deno?.env?.get === "function") {
    return runtime.Deno.env.get(key);
  }
  if (runtime.process?.env) {
    return runtime.process.env[key];
  }
  return undefined;
}

export class GeminiClient {
  private readonly apiKey: string;
  private readonly defaultModel: string;
  private readonly defaultThinkingLevel?: GeminiThinkingLevel;
  private readonly baseUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: GeminiClientConfig = {}) {
    // Resolve API key strictly from parameter or runtime environment (Deno / Node / Process)
    const envKey = getRuntimeEnv("GEMINI_API_KEY");

    this.apiKey = (config.apiKey || envKey || "").trim();

    // Resolve model name from environment variables with fallback to provisional Free-Tier model
    const envModel = getRuntimeEnv("GEMINI_MODEL") || getRuntimeEnv("GEMINI_PRIMARY_MODEL");

    this.defaultModel = (config.model || envModel || "gemini-3.5-flash-lite").trim();

    const envThinking = getRuntimeEnv("GEMINI_THINKING_LEVEL")?.trim().toUpperCase();
    const validThinkingLevels: GeminiThinkingLevel[] = ["MINIMAL", "LOW", "MEDIUM", "HIGH"];
    this.defaultThinkingLevel =
      config.thinkingLevel ||
      (envThinking && (validThinkingLevels as string[]).includes(envThinking)
        ? (envThinking as GeminiThinkingLevel)
        : undefined);

    this.baseUrl = (config.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 15000;
    this.maxRetries = config.maxRetries ?? 1;
    this.fetchFn = config.fetchFn || globalThis.fetch.bind(globalThis);
  }

  /**
   * Helper to inspect model name configured.
   */
  public getModel(): string {
    return this.defaultModel;
  }

  /**
   * Safe logger omitting sensitive secrets or candidate payloads.
   */
  private log(level: "info" | "warn" | "error", message: string, meta?: Record<string, unknown>) {
    const metaStr = meta ? ` ${JSON.stringify(meta)}` : "";
    if (level === "error") {
      console.error(`[GeminiClient] ${message}${metaStr}`);
    } else if (level === "warn") {
      console.warn(`[GeminiClient] ${message}${metaStr}`);
    } else {
      console.log(`[GeminiClient] ${message}${metaStr}`);
    }
  }

  /**
   * Helper to inspect thinkingLevel configured.
   */
  public getThinkingLevel(): GeminiThinkingLevel | undefined {
    return this.defaultThinkingLevel;
  }

  /**
   * Parses Retry-After headers and Google RetryInfo/QuotaFailure error bodies.
   */
  private parseRetryMetadata(
    response: Response,
    errText: string
  ): { retryAfterSeconds?: number; isDailyQuota: boolean } {
    let retryAfterSeconds: number | undefined;
    let isDailyQuota = false;

    const retryHeader = response.headers?.get?.("Retry-After");
    if (retryHeader) {
      const numeric = Number(retryHeader.trim());
      if (!Number.isNaN(numeric) && numeric >= 0) {
        retryAfterSeconds = Math.ceil(numeric);
      } else {
        const parsedDate = Date.parse(retryHeader);
        if (!Number.isNaN(parsedDate)) {
          retryAfterSeconds = Math.max(0, Math.ceil((parsedDate - Date.now()) / 1000));
        }
      }
    }

    if (errText) {
      if (
        /GenerateRequestsPerDay/i.test(errText) ||
        /per day limit exceeded/i.test(errText) ||
        /free_tier_requests/i.test(errText)
      ) {
        isDailyQuota = true;
      }

      const retryDelayMatch = errText.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
      if (retryDelayMatch) {
        const secs = Math.ceil(Number(retryDelayMatch[1]));
        if (!Number.isNaN(secs)) {
          retryAfterSeconds = secs;
          if (secs > 60) {
            isDailyQuota = true;
          }
        }
      }
    }

    return { retryAfterSeconds, isDailyQuota };
  }

  /**
   * Sanitizes markdown fences around JSON response string.
   */
  private cleanJsonResponse(text: string): string {
    let clean = text.trim();
    if (clean.startsWith("```json")) {
      clean = clean.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
    } else if (clean.startsWith("```")) {
      clean = clean.replace(/^```\s*/, "").replace(/```$/, "").trim();
    }
    return clean;
  }

  /**
   * Generates structured content using Gemini with strict JSON enforcement and runtime validation.
   */
  public async generateStructured<T>(
    options: GenerateStructuredOptions<T>
  ): Promise<GeminiResponse<T>> {
    const startTime = Date.now();
    const model = this.defaultModel;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const maxRetries = options.maxRetries ?? this.maxRetries;

    if (!this.apiKey) {
      this.log("error", "API key missing or empty");
      return {
        success: false,
        model,
        latencyMs: 0,
        attempts: 0,
        error: {
          code: "AI_AUTH_ERROR",
          message: "Gemini API key is not configured.",
          status: 401,
        },
      };
    }

    const generationConfig: Record<string, unknown> = {
      temperature: options.temperature ?? 0.7,
      responseMimeType: "application/json",
    };

    const thinkingLevel = options.thinkingLevel ?? this.defaultThinkingLevel;
    if (thinkingLevel) {
      generationConfig.thinkingConfig = { thinkingLevel };
    }

    if (options.responseSchema) {
      generationConfig.responseSchema = options.responseSchema;
    }

    const payload: Record<string, unknown> = {
      contents: [
        {
          role: "user",
          parts: [{ text: options.prompt }],
        },
      ],
      generationConfig,
    };

    if (options.systemInstruction) {
      payload.system_instruction = {
        parts: [{ text: options.systemInstruction }],
      };
    }

    const url = `${this.baseUrl}/models/${model}:generateContent`;
    let attempts = 0;
    let lastError: { code: string; message: string; status?: number; details?: string } = {
      code: "UNKNOWN",
      message: "No response from Gemini API",
    };

    while (attempts <= maxRetries) {
      attempts += 1;
      const attemptStart = Date.now();

      try {
        const signal = AbortSignal.timeout(timeoutMs);

        const response = await this.fetchFn(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": this.apiKey,
          },
          body: JSON.stringify(payload),
          signal,
        });

        const attemptDuration = Date.now() - attemptStart;
        const status = response.status;

        // 1. Permanent Failures: Fail fast without retry
        if (status === 401 || status === 403) {
          const errText = await response.text();
          this.log("error", `Permanent auth failure (HTTP ${status})`, { latencyMs: attemptDuration });
          return {
            success: false,
            model,
            httpStatus: status,
            latencyMs: Date.now() - startTime,
            attempts,
            error: {
              code: "AI_AUTH_ERROR",
              message: "Authentication failure with Gemini API. Please verify GEMINI_API_KEY.",
              status,
              details: errText.slice(0, 200),
            },
          };
        }

        if (status === 400) {
          const errText = await response.text();
          this.log("error", `Bad request format or schema rejection (HTTP 400)`, { latencyMs: attemptDuration });
          return {
            success: false,
            model,
            httpStatus: status,
            latencyMs: Date.now() - startTime,
            attempts,
            error: {
              code: "BAD_REQUEST",
              message: "Invalid prompt, generation config, or response schema provided.",
              status,
              details: errText.slice(0, 200),
            },
          };
        }

        if (status === 404) {
          const errText = await response.text();
          this.log("error", `Model not found (HTTP 404)`, { model, latencyMs: attemptDuration });
          return {
            success: false,
            model,
            httpStatus: status,
            latencyMs: Date.now() - startTime,
            attempts,
            error: {
              code: "MODEL_NOT_FOUND",
              message: `Configured model '${model}' is not supported or was not found.`,
              status,
              details: errText.slice(0, 200),
            },
          };
        }

        // 2. Rate Limit (429) or Overloaded Server (500, 503, 504)
        if (!response.ok) {
          const errText = await response.text();
          const isRateLimit = status === 429;
          const retryMeta = this.parseRetryMetadata(response, errText);

          // Daily Free-Tier quota exhaustion cannot be solved by retries; fail fast
          if (isRateLimit && retryMeta.isDailyQuota) {
            this.log("error", `Daily Gemini quota exhausted (HTTP 429)`, {
              latencyMs: attemptDuration,
              retryAfterSeconds: retryMeta.retryAfterSeconds,
            });
            return {
              success: false,
              model,
              httpStatus: status,
              latencyMs: Date.now() - startTime,
              attempts,
              error: {
                code: "DAILY_QUOTA_EXHAUSTED",
                message: "Daily Gemini API quota exhausted. Retrying cannot resolve daily limits.",
                status,
                retryable: false,
                retryAfterSeconds: retryMeta.retryAfterSeconds,
                details: errText.slice(0, 200),
              },
            };
          }

          this.log("warn", `Upstream transient error (HTTP ${status}), attempt ${attempts}/${maxRetries + 1}`, {
            status,
            latencyMs: attemptDuration,
            retryAfterSeconds: retryMeta.retryAfterSeconds,
          });

          const retryDelayExceeded =
            typeof retryMeta.retryAfterSeconds === "number" && retryMeta.retryAfterSeconds > 5;

          lastError = {
            code: isRateLimit ? "AI_RATE_LIMITED" : "AI_UNAVAILABLE",
            message: isRateLimit
              ? "Gemini API rate limit exceeded."
              : `Gemini service unavailable (HTTP ${status}).`,
            status,
            retryable: !retryDelayExceeded,
            retryAfterSeconds: retryMeta.retryAfterSeconds,
            details: errText.slice(0, 200),
          };

          // Respect Retry-After: do not sleep if Retry-After exceeds interactive budget (>5s)
          if (attempts <= maxRetries && !retryDelayExceeded) {
            const backoffMs =
              typeof retryMeta.retryAfterSeconds === "number" && retryMeta.retryAfterSeconds > 0
                ? Math.min(3000, retryMeta.retryAfterSeconds * 1000)
                : Math.min(2000, 300 * Math.pow(2, attempts - 1) + Math.random() * 100);
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
          break;
        }

        // 3. Success HTTP Response: Parse JSON candidates
        const body = await response.json();
        const rawText = body?.candidates?.[0]?.content?.parts?.[0]?.text;

        if (!rawText) {
          this.log("warn", "Empty text part in candidate response", { latencyMs: attemptDuration });
          lastError = {
            code: "EMPTY_RESPONSE",
            message: "Gemini returned empty candidate content.",
            status: 200,
          };
          if (attempts <= maxRetries) {
            continue;
          }
          break;
        }

        const cleanedJson = this.cleanJsonResponse(rawText);
        let parsed: unknown;
        try {
          parsed = JSON.parse(cleanedJson);
        } catch {
          this.log("warn", "Malformed JSON syntax from model", { latencyMs: attemptDuration });
          lastError = {
            code: "MALFORMED_JSON",
            message: "Model generated invalid JSON syntax.",
            status: 200,
            details: cleanedJson.slice(0, 150),
          };
          if (attempts <= maxRetries) {
            continue;
          }
          break;
        }

        // 4. Runtime Schema Validation (if validator provided)
        if (options.validator) {
          const valRes = options.validator(parsed);
          if (!valRes.success || !valRes.data) {
            this.log("warn", "Generated JSON failed schema validation", {
              errors: valRes.errors,
              latencyMs: attemptDuration,
            });
            lastError = {
              code: "SCHEMA_VALIDATION_ERROR",
              message: "Generated JSON did not meet the required schema contract.",
              status: 200,
              details: (valRes.errors || []).join("; "),
            };
            if (attempts <= maxRetries) {
              continue;
            }
            break;
          }

          return {
            success: true,
            data: valRes.data,
            rawJson: parsed,
            model,
            httpStatus: status,
            latencyMs: Date.now() - startTime,
            attempts,
          };
        }

        return {
          success: true,
          data: parsed as T,
          rawJson: parsed,
          model,
          httpStatus: status,
          latencyMs: Date.now() - startTime,
          attempts,
        };
      } catch (err: unknown) {
        const isTimeout =
          err instanceof Error &&
          (err.name === "TimeoutError" || err.message.toLowerCase().includes("timed out") || err.name === "AbortError");

        this.log("warn", `Request exception on attempt ${attempts}: ${err instanceof Error ? err.message : String(err)}`, {
          isTimeout,
        });

        lastError = {
          code: isTimeout ? "AI_TIMEOUT" : "NETWORK_ERROR",
          message: isTimeout
            ? `Gemini request timed out after ${timeoutMs}ms.`
            : `Network error connecting to Gemini API: ${err instanceof Error ? err.message : String(err)}`,
          status: isTimeout ? 504 : 503,
        };

        if (attempts <= maxRetries) {
          const backoffMs = Math.min(1500, 200 * Math.pow(2, attempts - 1));
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
      }
    }

    return {
      success: false,
      model,
      httpStatus: lastError.status,
      latencyMs: Date.now() - startTime,
      attempts,
      error: lastError,
    };
  }
}
