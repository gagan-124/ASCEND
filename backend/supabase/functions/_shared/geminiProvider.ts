/**
 * Gemini implementation of the provider-agnostic AIProvider interface.
 * Wraps the centralized GeminiClient without introducing multi-model fallback chains.
 */

import {
  type AIErrorCode,
  type AIProvider,
  type AIProviderResult,
  type AIStructuredRequest,
  type NormalizedAIError,
} from "./aiProvider.ts";
import { GeminiClient, type GeminiClientConfig, type GeminiResponse } from "./geminiClient.ts";

function mapGeminiErrorCode(code: string): AIErrorCode {
  switch (code) {
    case "AI_AUTH_ERROR":
      return "AUTH_ERROR";
    case "BAD_REQUEST":
      return "BAD_REQUEST";
    case "MODEL_NOT_FOUND":
      return "MODEL_NOT_FOUND";
    case "DAILY_QUOTA_EXHAUSTED":
      return "DAILY_QUOTA_EXHAUSTED";
    case "AI_RATE_LIMITED":
      return "RATE_LIMITED";
    case "AI_UNAVAILABLE":
      return "SERVICE_UNAVAILABLE";
    case "AI_TIMEOUT":
      return "TIMEOUT";
    case "EMPTY_RESPONSE":
    case "MALFORMED_JSON":
      return "MALFORMED_RESPONSE";
    case "SCHEMA_VALIDATION_ERROR":
      return "VALIDATION_ERROR";
    case "NETWORK_ERROR":
      return "NETWORK_ERROR";
    default:
      return "UNKNOWN";
  }
}

export class GeminiProvider implements AIProvider {
  public readonly providerName = "gemini";
  private readonly client: GeminiClient;

  constructor(config: GeminiClientConfig = {}) {
    this.client = new GeminiClient(config);
  }

  public get modelId(): string {
    return this.client.getModel();
  }

  public async generateStructured<T>(
    request: AIStructuredRequest<T>
  ): Promise<AIProviderResult<T>> {
    const res: GeminiResponse<T> = await this.client.generateStructured<T>({
      prompt: request.prompt,
      systemInstruction: request.systemInstruction,
      responseSchema: request.responseSchema,
      validator: request.validator,
      temperature: request.temperature,
      timeoutMs: request.timeoutMs,
      maxRetries: request.maxRetries,
    });

    if (res.success && res.data !== undefined) {
      return {
        success: true,
        provider: this.providerName,
        model: res.model,
        data: res.data,
        rawJson: res.rawJson,
        httpStatus: res.httpStatus ?? 200,
        latencyMs: res.latencyMs,
        attempts: res.attempts,
      };
    }

    const rawErr = res.error;
    const mappedCode = mapGeminiErrorCode(rawErr?.code || "UNKNOWN");
    const httpStatus = res.httpStatus ?? rawErr?.status ?? 503;

    const normalizedError: NormalizedAIError = {
      code: mappedCode,
      message: rawErr?.message || "Gemini request failed.",
      httpStatus,
      retryable:
        rawErr?.retryable ??
        (mappedCode === "RATE_LIMITED" ||
          mappedCode === "SERVICE_UNAVAILABLE" ||
          mappedCode === "TIMEOUT" ||
          mappedCode === "NETWORK_ERROR"),
      retryAfterSeconds: rawErr?.retryAfterSeconds,
      details: rawErr?.details,
    };

    return {
      success: false,
      provider: this.providerName,
      model: res.model,
      httpStatus,
      latencyMs: res.latencyMs,
      attempts: res.attempts,
      error: normalizedError,
    };
  }
}
