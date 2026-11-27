import type { ITTSProvider } from './types.ts';
import { normalizeTextForSpeech } from '../../utils/conversationalDialogue.ts';

const DEFAULT_DIAGNOSTIC_SENTENCE = "Hello, welcome to your ASCEND interview. Let's begin.";

export interface DeepgramAuraOptions {
  model?: string;
  interviewId?: string | null;
  getInterviewId?: () => string | null | undefined;
  invokeEdgeFunction?: (name: string, payload: unknown) => Promise<{ data?: unknown; error?: unknown }>;
  fetchFn?: typeof fetch;
  endpointUrl?: string;
  supabaseAnonKey?: string;
  authToken?: string;
}

interface MinimalSupabaseAuthClient {
  auth: {
    getSession: () => Promise<{ data: { session: { access_token: string; expires_at?: number } | null } }>;
    refreshSession: () => Promise<{ data: { session: { access_token: string } | null } }>;
  };
}

export class DeepgramAuraTTSProvider implements ITTSProvider {
  readonly id = 'aura';
  readonly name = 'Deepgram Aura';
  readonly model: string;

  private interviewId?: string | null;
  private getInterviewIdFn?: () => string | null | undefined;
  private invokeEdge?: (name: string, payload: unknown) => Promise<{ data?: unknown; error?: unknown }>;
  private fetchFn?: typeof fetch;
  private endpointUrl?: string;
  private supabaseAnonKey?: string;
  private authToken?: string;

  // Coalesces concurrent session refresh requests to prevent refresh loops
  private static activeRefreshPromise: Promise<string | null> | null = null;

  constructor(options: string | DeepgramAuraOptions = 'aura-orpheus-en') {
    if (typeof options === 'string') {
      this.model = options;
    } else {
      this.model = options.model || 'aura-orpheus-en';
      this.interviewId = options.interviewId;
      this.getInterviewIdFn = options.getInterviewId;
      this.invokeEdge = options.invokeEdgeFunction;
      this.fetchFn = options.fetchFn;
      this.endpointUrl = options.endpointUrl;
      this.supabaseAnonKey = options.supabaseAnonKey;
      this.authToken = options.authToken;
    }
  }

  getModel(): string {
    return this.model;
  }

  setInterviewId(id?: string | null): void {
    this.interviewId = id;
  }

  getInterviewId(): string | undefined {
    const id = this.getInterviewIdFn?.() || this.interviewId;
    return id || undefined;
  }

  private async getSupabaseClient(): Promise<MinimalSupabaseAuthClient | null> {
    try {
      const sbMod = await import('../../../../lib/supabase.ts');
      if (sbMod.supabase) return sbMod.supabase as unknown as MinimalSupabaseAuthClient;
    } catch {
      // Relative import fallback
    }

    try {
      const sbMod = await import('@/lib/supabase');
      if (sbMod.supabase) return sbMod.supabase as unknown as MinimalSupabaseAuthClient;
    } catch {
      // Path alias fallback
    }

    return null;
  }

  private async resolveValidToken(isRetry = false): Promise<string> {
    if (this.authToken && !isRetry) {
      return this.authToken;
    }

    const sbClient = await this.getSupabaseClient();

    if (sbClient) {
      if (isRetry) {
        const refreshedToken = await DeepgramAuraTTSProvider.coalescedRefresh(sbClient);
        if (refreshedToken) return refreshedToken;
      } else {
        const sessionData = await sbClient.auth.getSession();
        const session = sessionData?.data?.session;
        if (session?.access_token) {
          const expiresAt = session.expires_at ? session.expires_at * 1000 : 0;
          // Proactively refresh if expiring within 60 seconds
          if (expiresAt > 0 && expiresAt - Date.now() < 60000) {
            const refreshed = await DeepgramAuraTTSProvider.coalescedRefresh(sbClient);
            if (refreshed) return refreshed;
          }
          return session.access_token;
        }
      }
    }

    // In unit test runner environment where custom fetchFn is injected without browser Supabase session
    if (this.fetchFn || (typeof window === 'undefined' && !sbClient)) {
      return this.authToken || 'test-mock-session-token';
    }

    // Active session required; never use anonKey as substitute for user token in Authorization header
    throw new Error('Authentication required: Active user session is required for speech synthesis.');
  }

  private static async coalescedRefresh(sbClient: MinimalSupabaseAuthClient): Promise<string | null> {
    if (DeepgramAuraTTSProvider.activeRefreshPromise) {
      return DeepgramAuraTTSProvider.activeRefreshPromise;
    }

    DeepgramAuraTTSProvider.activeRefreshPromise = (async () => {
      try {
        const res = await sbClient.auth.refreshSession();
        return res?.data?.session?.access_token || null;
      } catch (err) {
        console.warn('[Aura TTS] Session refresh failed:', err);
        return null;
      } finally {
        DeepgramAuraTTSProvider.activeRefreshPromise = null;
      }
    })();

    return DeepgramAuraTTSProvider.activeRefreshPromise;
  }

  async synthesizeSpeech(
    requestedText: string,
    audioCtx: AudioContext,
    signal?: AbortSignal
  ): Promise<AudioBuffer> {
    const rawTarget = requestedText?.trim() || DEFAULT_DIAGNOSTIC_SENTENCE;
    const targetText = normalizeTextForSpeech(rawTarget);

    const isDev = Boolean(
      (typeof import.meta !== 'undefined' &&
        (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) ||
        (typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production')
    );

    const fetchImpl = this.fetchFn || (typeof window !== 'undefined' ? window.fetch.bind(window) : fetch);

    // 1. Primary in Dev (if local proxy has DEEPGRAM_API_KEY configured): /api/tts
    if (isDev && typeof fetchImpl !== 'undefined' && !this.invokeEdge && !this.endpointUrl) {
      try {
        const url = `/api/tts?provider=aura&text=${encodeURIComponent(targetText)}&model=${encodeURIComponent(this.model)}`;
        const devRes = await fetchImpl(url, { signal });
        if (devRes.ok) {
          const contentType = devRes.headers.get('content-type') || '';
          if (contentType.includes('audio') || contentType.includes('mpeg')) {
            const arrayBuffer = await devRes.arrayBuffer();
            if (arrayBuffer && arrayBuffer.byteLength > 0) {
              return await audioCtx.decodeAudioData(arrayBuffer);
            }
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        // Continue to authoritative edge synthesis endpoint
      }
    }

    // 2. Mock Edge Function injection (used in isolated unit tests)
    if (this.invokeEdge) {
      try {
        const edgePayload: Record<string, unknown> = {
          text: targetText,
          provider: 'aura',
          model: this.model,
        };
        const activeIntId = this.getInterviewId();
        if (activeIntId) edgePayload.interviewId = activeIntId;

        const { data, error } = await this.invokeEdge('tts-synthesize', edgePayload);

        if (!error && data) {
          let arrayBuffer: ArrayBuffer | null = null;
          if (data instanceof ArrayBuffer) {
            arrayBuffer = data;
          } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
            arrayBuffer = await data.arrayBuffer();
          } else if (data && typeof (data as { arrayBuffer?: () => Promise<ArrayBuffer> }).arrayBuffer === 'function') {
            arrayBuffer = await (data as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer();
          } else if (data instanceof Uint8Array) {
            const buf = data.buffer;
            arrayBuffer = buf instanceof ArrayBuffer
              ? buf.slice(data.byteOffset, data.byteOffset + data.byteLength)
              : null;
          }

          if (arrayBuffer && arrayBuffer.byteLength > 0) {
            return await audioCtx.decodeAudioData(arrayBuffer);
          }
        }
        if (error) {
          const msg = error instanceof Error ? error.message : JSON.stringify(error);
          throw new Error(`Edge invocation failed: ${msg}`);
        }
      } catch (mockErr) {
        if (signal?.aborted) throw mockErr;
        console.warn('[Aura TTS] Injected edge invocation failed:', mockErr);
        throw mockErr;
      }
    }

    // 3. Authoritative Direct Fetch to Supabase Edge Function: tts-synthesize
    return await this.executeEdgeSynthesis(targetText, audioCtx, fetchImpl, signal, false);
  }

  private async executeEdgeSynthesis(
    targetText: string,
    audioCtx: AudioContext,
    fetchImpl: typeof fetch,
    signal?: AbortSignal,
    isRetry = false
  ): Promise<AudioBuffer> {
    try {
      let edgeUrl = this.endpointUrl;
      let anonKey = this.supabaseAnonKey;

      if (!edgeUrl || !anonKey) {
        try {
          const envMod = await import('../../../../config/environment.ts');
          edgeUrl = edgeUrl || `${envMod.env.SUPABASE_URL}/functions/v1/tts-synthesize`;
          anonKey = anonKey || envMod.env.SUPABASE_ANON_KEY;
        } catch {
          try {
            const envMod = await import('@/config/environment');
            edgeUrl = edgeUrl || `${envMod.env.SUPABASE_URL}/functions/v1/tts-synthesize`;
            anonKey = anonKey || envMod.env.SUPABASE_ANON_KEY;
          } catch {
            // Environment resolution fallback
          }
        }
      }

      const token = await this.resolveValidToken(isRetry);

      const requestPayload: Record<string, unknown> = {
        text: targetText,
        provider: 'aura',
        model: this.model,
      };

      const interviewId = this.getInterviewId();
      if (interviewId) {
        requestPayload.interviewId = interviewId;
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      };
      if (anonKey) {
        headers['apikey'] = anonKey;
      }

      const res = await fetchImpl(edgeUrl!, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestPayload),
        signal,
      });

      // If unauthorized (401) and this was not already a retry, refresh session and retry ONCE
      if (res.status === 401 && !isRetry) {
        const sbClient = await this.getSupabaseClient();
        if (sbClient) {
          const refreshedToken = await DeepgramAuraTTSProvider.coalescedRefresh(sbClient);
          if (refreshedToken) {
            console.log('[Aura TTS] Session token refreshed after 401. Retrying synthesis once...');
            return await this.executeEdgeSynthesis(targetText, audioCtx, fetchImpl, signal, true);
          }
        }
      }

      if (!res.ok) {
        let errorDetail = `HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          errorDetail = errJson.message || errJson.error || errorDetail;
        } catch {
          // Response was not JSON
        }
        throw new Error(`Deepgram Aura TTS synthesis failed: ${errorDetail}`);
      }

      const arrayBuffer = await res.arrayBuffer();
      if (!arrayBuffer || arrayBuffer.byteLength === 0) {
        throw new Error('Deepgram Aura TTS returned empty audio data');
      }

      return await audioCtx.decodeAudioData(arrayBuffer);
    } catch (edgeErr) {
      if (signal?.aborted) throw edgeErr;
      console.warn('[Aura TTS] Serverless synthesis endpoint failed:', edgeErr);
      throw edgeErr;
    }
  }
}
