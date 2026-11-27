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

    // 3. Validate Deepgram Server Secret
    const deepgramApiKey = Deno.env.get("DEEPGRAM_API_KEY");
    if (!deepgramApiKey) {
      console.error("[EDGE_FUNCTION] DEEPGRAM_API_KEY is not configured in Supabase Edge Secrets.");
      return new Response(
        JSON.stringify({
          error: "CONFIGURATION_ERROR",
          message: "Deepgram API key is not configured in Edge secrets.",
        }),
        { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 4. Request Short-Lived Scoped Token from Deepgram Token-Grant API
    // Official endpoint: POST https://api.deepgram.com/v1/auth/grant
    // Default TTL is 30s; we configure 120s to ensure reliable WebSocket handshake even on high-latency networks.
    const ttlSeconds = 120;
    const dgResponse = await fetch("https://api.deepgram.com/v1/auth/grant", {
      method: "POST",
      headers: {
        "Authorization": `Token ${deepgramApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ttl_seconds: ttlSeconds }),
    });

    if (!dgResponse.ok) {
      const errText = await dgResponse.text();
      console.error(
        `[EDGE_FUNCTION] Deepgram token grant failed (HTTP ${dgResponse.status}):`,
        errText.substring(0, 150)
      );
      return new Response(
        JSON.stringify({
          error: "PROVIDER_ERROR",
          message: "Failed to generate temporary Deepgram access token from upstream service.",
        }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const dgData = await dgResponse.json();
    const accessToken = dgData?.access_token;
    if (!accessToken || typeof accessToken !== "string") {
      console.error("[EDGE_FUNCTION] Malformed response from Deepgram grant endpoint.");
      return new Response(
        JSON.stringify({
          error: "PROVIDER_ERROR",
          message: "Upstream token service returned an unexpected response format.",
        }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 5. Return Temporary Scoped Credentials
    return new Response(
      JSON.stringify({
        token: accessToken,
        expiresIn: dgData?.expires_in || ttlSeconds,
        model: "nova-3",
        url: "wss://api.deepgram.com/v1/listen",
        tts: {
          fluxUrl: "wss://api.deepgram.com/v2/speak",
          fluxModel: "flux-haley-en",
          auraModel: "aura-orpheus-en",
        },
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err) {
    console.error("[EDGE_FUNCTION] Unexpected unhandled error:", err);
    return new Response(
      JSON.stringify({
        error: "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : "Unexpected internal error",
      }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
