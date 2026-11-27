import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// @ts-ignore Supabase Edge Runtime resolves JSR imports at deployment
import { createClient } from "jsr:@supabase/supabase-js@2";
import { GeminiProvider } from "../_shared/geminiProvider.ts";
import { InterviewOrchestrator } from "../_shared/interviewOrchestrator.ts";
import { SupabaseInterviewStore } from "../_shared/supabaseInterviewStore.ts";

// Ambient declarations for Deno runtime when inspected in environments without Deno LSP
declare const Deno: {
  serve: (handler: (req: Request) => Promise<Response> | Response) => void;
  env: {
    get: (key: string) => string | undefined;
  };
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse(
      { error: "METHOD_NOT_ALLOWED", message: "Only POST requests are allowed" },
      405
    );
  }

  try {
    // 1. Verify User Authentication Token
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse({ error: "UNAUTHORIZED", message: "Missing Authorization header" }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !supabaseServiceKey) {
      return jsonResponse(
        {
          error: "CONFIGURATION_ERROR",
          message: "Supabase server environment variables not configured",
        },
        500
      );
    }

    const supabaseUserClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user },
      error: userError,
    } = await supabaseUserClient.auth.getUser();

    if (userError || !user) {
      return jsonResponse(
        {
          error: "UNAUTHORIZED",
          message: userError?.message || "Invalid or expired session token",
        },
        401
      );
    }

    // 2. Validate Gemini Server Secret
    const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
    if (!geminiApiKey) {
      console.error("[EDGE_FUNCTION] GEMINI_API_KEY is not configured in Supabase Edge Secrets.");
      return jsonResponse(
        {
          error: "AI_CONFIGURATION_ERROR",
          message: "Gemini AI API key is not configured in Edge Function secrets.",
        },
        503
      );
    }

    // 3. Parse and Validate Request Body
    let rawBody: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return jsonResponse(
          { error: "BAD_REQUEST", message: "Request body must be a JSON object." },
          400
        );
      }
      rawBody = parsed as Record<string, unknown>;
    } catch {
      return jsonResponse(
        { error: "BAD_REQUEST", message: "Invalid JSON request body." },
        400
      );
    }

    const interviewId = typeof rawBody.interviewId === "string" ? rawBody.interviewId.trim() : "";
    const questionId = typeof rawBody.questionId === "string" ? rawBody.questionId.trim() : "";
    const candidateResponse =
      typeof rawBody.candidateResponse === "string" ? rawBody.candidateResponse : "";
    const durationSeconds =
      typeof rawBody.durationSeconds === "number" && Number.isFinite(rawBody.durationSeconds)
        ? rawBody.durationSeconds
        : undefined;

    if (!interviewId || !questionId) {
      return jsonResponse(
        { error: "BAD_REQUEST", message: "interviewId and questionId are required." },
        400
      );
    }

    // 4. Delegate to Centralized AI Provider & Interview Orchestrator
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    const aiProvider = new GeminiProvider({
      apiKey: geminiApiKey,
      defaultTimeoutMs: 15000,
      maxRetries: 1,
    });
    const store = new SupabaseInterviewStore(supabaseAdmin);
    const orchestrator = new InterviewOrchestrator({ aiProvider, store });

    const result = await orchestrator.evaluateLiveAnswer(user.id, {
      interviewId,
      questionId,
      candidateResponse,
      durationSeconds,
    });

    if (!result.ok) {
      console.warn("[EDGE_FUNCTION] Submit interview turn rejected:", {
        status: result.error.httpStatus,
        code: result.error.error,
        retryAfterSeconds: result.error.retryAfterSeconds ?? null,
      });
      return jsonResponse(
        {
          error: result.error.error,
          message: result.error.message,
          ...(result.error.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: result.error.retryAfterSeconds }
            : {}),
        },
        result.error.httpStatus
      );
    }

    return jsonResponse(result.data, 200);
  } catch (err) {
    console.error(
      "[EDGE_FUNCTION] Unexpected unhandled error in submit-interview-turn:",
      err instanceof Error ? err.message : "Unknown error"
    );
    return jsonResponse(
      {
        error: "INTERNAL_ERROR",
        message: "An unexpected error occurred while processing the interview turn.",
      },
      500
    );
  }
});
