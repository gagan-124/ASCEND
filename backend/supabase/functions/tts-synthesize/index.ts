import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// @ts-ignore Supabase Edge Runtime resolves JSR imports at deployment
import { createClient } from "jsr:@supabase/supabase-js@2";

// Ambient declarations for Deno runtime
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

const MAX_TEXT_LENGTH = 2000;
const MAX_REQUEST_BODY_BYTES = 65536; // 64 KB maximum payload
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_AURA_MODELS = new Set([
  "aura-asteria-en",
  "aura-orpheus-en",
  "aura-luna-en",
  "aura-stella-en",
  "aura-athena-en",
  "aura-hera-en",
  "aura-orion-en",
  "aura-arcas-en",
  "aura-perseus-en",
  "aura-angus-en",
  "aura-helios-en",
  "aura-zeus-en",
]);

const ALLOWED_FLUX_MODELS = new Set([
  "flux-haley-en",
]);

const ALLOWED_SAMPLE_RATES = new Set([8000, 16000, 24000, 32000, 48000]);

// Upstream timeout is bounded to 6500ms to allow edge function to return a clean 504
// before frontend client-side deadline (8000ms) triggers.
const UPSTREAM_TIMEOUT_MS = 6500;

// Rate limiting: In-memory sliding window per user ID
// Limits each authenticated user to 30 requests per minute
const RATE_LIMIT_WINDOW_MS = 60000;
const MAX_REQUESTS_PER_WINDOW = 30;
const userRequestTimestamps = new Map<string, number[]>();

function checkRateLimit(userId: string): boolean {
  const now = Date.now();
  const timestamps = userRequestTimestamps.get(userId) || [];
  const recent = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
    userRequestTimestamps.set(userId, recent);
    return false;
  }
  recent.push(now);
  userRequestTimestamps.set(userId, recent);
  return true;
}

Deno.serve(async (req: Request) => {
  // 1. Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "METHOD_NOT_ALLOWED", message: "Only POST requests are allowed" }),
      { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  try {
    // 2. Authenticate Request with Supabase Auth
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "UNAUTHORIZED", message: "Missing Authorization header" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !supabaseAnonKey) {
      return new Response(
        JSON.stringify({
          error: "CONFIGURATION_ERROR",
          message: "Supabase server environment variables not configured",
        }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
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
      return new Response(
        JSON.stringify({
          error: "UNAUTHORIZED",
          message: userError?.message || "Invalid or expired session token",
        }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 3. Enforce Per-User Rate Limiting
    if (!checkRateLimit(user.id)) {
      return new Response(
        JSON.stringify({
          error: "RATE_LIMITED",
          message: "Per-user synthesis rate limit exceeded. Please wait a moment before trying again.",
        }),
        { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 4. Parse and Validate Request Payload
    const contentLength = req.headers.get("content-length");
    if (contentLength && parseInt(contentLength, 10) > MAX_REQUEST_BODY_BYTES) {
      return new Response(
        JSON.stringify({
          error: "PAYLOAD_TOO_LARGE",
          message: `Request body exceeds maximum size of ${MAX_REQUEST_BODY_BYTES} bytes`,
        }),
        { status: 413, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    let payload: { text?: string; provider?: string; model?: string; sampleRate?: number; interviewId?: string };
    try {
      payload = await req.json();
    } catch {
      return new Response(
        JSON.stringify({ error: "BAD_REQUEST", message: "Invalid JSON body" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (typeof payload !== "object" || payload === null) {
      return new Response(
        JSON.stringify({ error: "BAD_REQUEST", message: "JSON body must be an object" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const rawText = typeof payload.text === "string" ? payload.text.trim() : "";
    if (!rawText) {
      return new Response(
        JSON.stringify({ error: "BAD_REQUEST", message: "Text parameter is required and must be non-empty" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (rawText.length > MAX_TEXT_LENGTH) {
      return new Response(
        JSON.stringify({
          error: "PAYLOAD_TOO_LARGE",
          message: `Text exceeds maximum allowed length of ${MAX_TEXT_LENGTH} characters`,
        }),
        { status: 413, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 5. Mandatory Interview Session Authorization Check
    const rawInterviewId = payload.interviewId;
    if (!rawInterviewId || typeof rawInterviewId !== "string" || !rawInterviewId.trim()) {
      return new Response(
        JSON.stringify({
          error: "BAD_REQUEST",
          message: "The 'interviewId' parameter is required. TTS synthesis must be associated with an active interview session.",
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const interviewId = rawInterviewId.trim();
    if (!UUID_REGEX.test(interviewId)) {
      return new Response(
        JSON.stringify({
          error: "BAD_REQUEST",
          message: "Invalid 'interviewId' format. Must be a valid UUID.",
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const dbClient = supabaseServiceKey
      ? createClient(supabaseUrl, supabaseServiceKey)
      : supabaseUserClient;

    const { data: interview, error: intErr } = await dbClient
      .from("interviews")
      .select("id, user_id, status")
      .eq("id", interviewId)
      .maybeSingle();

    if (intErr) {
      return new Response(
        JSON.stringify({ error: "DATABASE_ERROR", message: `Failed to verify interview: ${intErr.message}` }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (!interview) {
      return new Response(
        JSON.stringify({ error: "NOT_FOUND", message: "Interview session not found" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (interview.user_id !== user.id) {
      return new Response(
        JSON.stringify({ error: "FORBIDDEN", message: "Access denied. You do not own this interview session." }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (interview.status !== "in_progress") {
      return new Response(
        JSON.stringify({
          error: "INVALID_STATE",
          message: `Cannot synthesize speech for an interview session with status '${interview.status}'.`,
        }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 6. Validate Deepgram Server Secret
    const deepgramApiKey = Deno.env.get("DEEPGRAM_API_KEY");
    if (!deepgramApiKey) {
      return new Response(
        JSON.stringify({
          error: "CONFIGURATION_ERROR",
          message: "Deepgram API key is not configured in Edge secrets",
        }),
        { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const provider = payload.provider || (payload.model?.startsWith("flux-") ? "flux" : "aura");
    const rawSampleRate = typeof payload.sampleRate === "number" ? Math.floor(payload.sampleRate) : 24000;
    const sampleRate = ALLOWED_SAMPLE_RATES.has(rawSampleRate) ? rawSampleRate : 24000;

    let model = "";
    if (provider === "flux") {
      model = payload.model || "flux-haley-en";
      if (!ALLOWED_FLUX_MODELS.has(model)) {
        return new Response(
          JSON.stringify({
            error: "INVALID_MODEL",
            message: `Flux model '${model}' is not in the approved allowlist`,
          }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    } else if (provider === "aura") {
      model = payload.model || "aura-orpheus-en";
      if (!ALLOWED_AURA_MODELS.has(model)) {
        return new Response(
          JSON.stringify({
            error: "INVALID_MODEL",
            message: `Aura model '${model}' is not in the approved allowlist`,
          }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    } else {
      return new Response(
        JSON.stringify({
          error: "INVALID_PROVIDER",
          message: `Provider '${provider}' is not supported. Use 'aura' or 'flux'.`,
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 7. Construct Upstream Deepgram Request with URL and URLSearchParams
    let dgUrl: URL;
    let dgHeaders: Record<string, string>;
    let dgBody: string;

    if (provider === "flux") {
      dgUrl = new URL("https://api.deepgram.com/v2/speak");
      dgUrl.searchParams.set("model", model);
      dgUrl.searchParams.set("encoding", "linear16");
      dgUrl.searchParams.set("sample_rate", sampleRate.toString());
      dgHeaders = {
        "Authorization": `Token ${deepgramApiKey}`,
        "Content-Type": "application/json",
      };
      dgBody = JSON.stringify({ text: rawText });
    } else {
      dgUrl = new URL("https://api.deepgram.com/v1/speak");
      dgUrl.searchParams.set("model", model);
      dgUrl.searchParams.set("encoding", "mp3");
      dgHeaders = {
        "Authorization": `Token ${deepgramApiKey}`,
        "Content-Type": "text/plain",
      };
      dgBody = rawText;
    }

    // 8. Execute Upstream Request with Coordinated Timeout & Cancellation Propagation
    const timeoutSignal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
    const fetchSignal = req.signal ? AbortSignal.any([req.signal, timeoutSignal]) : timeoutSignal;

    let dgResponse: Response;
    try {
      dgResponse = await fetch(dgUrl.toString(), {
        method: "POST",
        headers: dgHeaders,
        body: dgBody,
        signal: fetchSignal,
      });
    } catch (fetchErr: unknown) {
      if (req.signal?.aborted) {
        console.log(`[tts-synthesize] Request aborted by client for user ${user.id}`);
        return new Response(
          JSON.stringify({ error: "CLIENT_ABORTED", message: "Client cancelled the request" }),
          { status: 499, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      const isTimeout =
        (fetchErr instanceof DOMException && fetchErr.name === "TimeoutError") ||
        (fetchErr instanceof Error && fetchErr.name === "TimeoutError");
      if (isTimeout) {
        return new Response(
          JSON.stringify({
            error: "UPSTREAM_TIMEOUT",
            message: "Upstream TTS synthesis request timed out",
          }),
          { status: 504, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      throw fetchErr;
    }

    if (!dgResponse.ok) {
      if (dgResponse.status === 429) {
        return new Response(
          JSON.stringify({
            error: "RATE_LIMITED",
            message: "Upstream TTS provider rate limit exceeded",
          }),
          { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      console.error(`[tts-synthesize] Deepgram upstream error HTTP ${dgResponse.status}`);
      return new Response(
        JSON.stringify({
          error: "UPSTREAM_ERROR",
          status: dgResponse.status,
          message: "Deepgram speech synthesis upstream failed",
        }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const audioBytes = await dgResponse.arrayBuffer();
    if (!audioBytes || audioBytes.byteLength === 0) {
      return new Response(
        JSON.stringify({
          error: "INVALID_UPSTREAM_RESPONSE",
          message: "Deepgram returned empty audio payload",
        }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const contentType = provider === "flux" ? `audio/l16;rate=${sampleRate}` : "audio/mpeg";

    console.log(
      `[tts-synthesize] User ${user.id} synthesized speech via ${provider}:${model} (${rawText.length} chars, ${audioBytes.byteLength} bytes)`
    );

    return new Response(audioBytes, {
      status: 200,
      headers: {
        ...corsHeaders,
        "Content-Type": contentType,
        "Content-Length": audioBytes.byteLength.toString(),
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    });
  } catch (err) {
    console.error("[tts-synthesize] Unhandled error:", err instanceof Error ? err.message : "Internal error");
    return new Response(
      JSON.stringify({
        error: "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : "Internal server error",
      }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
