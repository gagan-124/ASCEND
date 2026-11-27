/**
 * Lightweight, provider-agnostic AI service contract and normalized error model.
 * Keeps interview orchestration decoupled from specific LLM vendor APIs.
 */

export type AIErrorCode =
  | "AUTH_ERROR"
  | "BAD_REQUEST"
  | "MODEL_NOT_FOUND"
  | "DAILY_QUOTA_EXHAUSTED"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "TIMEOUT"
  | "MALFORMED_RESPONSE"
  | "VALIDATION_ERROR"
  | "NETWORK_ERROR"
  | "UNKNOWN";

export interface NormalizedAIError {
  code: AIErrorCode;
  message: string;
  httpStatus: number;
  retryable: boolean;
  retryAfterSeconds?: number;
  details?: string;
}

export interface AIStructuredRequest<T> {
  prompt: string;
  systemInstruction?: string;
  responseSchema?: Record<string, unknown>;
  validator?: (data: unknown) => { success: boolean; data?: T; errors?: string[] };
  temperature?: number;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface AIProviderResult<T> {
  success: boolean;
  provider: string;
  model: string;
  data?: T;
  rawJson?: unknown;
  httpStatus?: number;
  latencyMs: number;
  attempts: number;
  error?: NormalizedAIError;
}

export interface AIProvider {
  readonly providerName: string;
  readonly modelId: string;
  generateStructured<T>(request: AIStructuredRequest<T>): Promise<AIProviderResult<T>>;
}
