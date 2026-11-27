import type { ITTSProvider, ITTSPlaybackHandle } from './types.ts';
import { normalizeTextForSpeech } from '../../utils/conversationalDialogue.ts';

export interface DeepgramFluxOptions {
  model?: string;
  sampleRate?: number;
  maxTextLength?: number;
  getToken?: () => Promise<{ token: string; expiresIn: number }>;
  webSocketFactory?: (url: string, protocols?: string | string[]) => WebSocket;
  invokeEdgeFunction?: (name: string, payload: unknown) => Promise<{ data?: unknown; error?: unknown }>;
}

/**
 * Utility to convert raw Linear16 PCM (signed 16-bit little-endian) to Web Audio AudioBuffer.
 */
export function pcmToAudioBuffer(
  pcmData: ArrayBuffer,
  audioCtx: AudioContext,
  sampleRate = 24000
): AudioBuffer {
  const int16 = new Int16Array(pcmData);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    // Convert 16-bit signed integer (-32768 to 32767) to normalized float (-1.0 to 1.0)
    float32[i] = int16[i] / 32768.0;
  }

  const audioBuffer = audioCtx.createBuffer(1, float32.length, sampleRate);
  audioBuffer.copyToChannel(float32, 0);
  return audioBuffer;
}

/**
 * Deepgram Flux TTS Provider
 * Uses Deepgram's streaming-first /v2/speak WebSocket API with client-side progressive scheduled playback,
 * short-lived temporary token authentication, and instant barge-in interruption.
 */
export class DeepgramFluxTTSProvider implements ITTSProvider {
  readonly id = 'flux';
  readonly name = 'Deepgram Flux TTS';

  private model: string;
  private sampleRate: number;
  private maxTextLength: number;
  private customGetToken?: () => Promise<{ token: string; expiresIn: number }>;
  private wsFactory: (url: string, protocols?: string | string[]) => WebSocket;
  private invokeEdge?: (name: string, payload: unknown) => Promise<{ data?: unknown; error?: unknown }>;

  constructor(options: DeepgramFluxOptions = {}) {
    this.model = options.model || 'flux-haley-en';
    this.sampleRate = options.sampleRate || 24000;
    this.maxTextLength = options.maxTextLength || 2000;
    this.customGetToken = options.getToken;
    this.wsFactory =
      options.webSocketFactory ||
      ((url, protocols) => new WebSocket(url, protocols));
    this.invokeEdge = options.invokeEdgeFunction;
  }

  private async fetchToken(): Promise<string> {
    if (this.customGetToken) {
      const res = await this.customGetToken();
      return res.token;
    }

    // 1. Try interviewsApi in browser environment
    if (typeof window !== 'undefined') {
      try {
        const { interviewsApi } = await import('@/services/api/interviews');
        const res = await interviewsApi.getDeepgramToken();
        if (res?.token) return res.token;
      } catch {
        // Fall through to dev middleware
      }
    }

    // 2. Dev mode middleware fallback
    if (typeof fetch !== 'undefined') {
      try {
        const devRes = await fetch('/api/deepgram-token', { method: 'POST' });
        if (devRes.ok) {
          const data = await devRes.json();
          if (data?.token) return data.token;
        }
      } catch {
        // Safe ignore
      }
    }

    throw new Error('Unable to obtain temporary Deepgram token for Flux TTS');
  }

  /**
   * Progressive streaming speech synthesis via Deepgram /v2/speak WebSockets.
   * Chunks are scheduled back-to-back as they arrive, enabling immediate audio playback (TTFA ~80-150ms).
   */
  async streamSpeech(
    requestedText: string,
    audioCtx: AudioContext,
    analyser: AnalyserNode,
    signal?: AbortSignal,
    onPlaybackStarted?: () => void
  ): Promise<ITTSPlaybackHandle> {
    const rawTarget = requestedText?.trim() || '';
    if (!rawTarget) {
      return { stop: () => {}, finished: Promise.resolve() };
    }

    // Cost & runaway prompt protection
    let targetText = normalizeTextForSpeech(rawTarget);
    if (targetText.length > this.maxTextLength) {
      console.warn(
        `[Flux TTS] Text exceeds maximum length of ${this.maxTextLength} characters (${targetText.length}). Truncating to avoid excessive token consumption.`
      );
      targetText = targetText.slice(0, this.maxTextLength);
    }

    // 1. Fetch short-lived token from authorized service
    const tempToken = await this.fetchToken();

    if (signal?.aborted) {
      throw new Error('TTS synthesis aborted before WebSocket connection');
    }

    // 2. Build WebSocket URL for Flux /v2/speak
    const url = `wss://api.deepgram.com/v2/speak?model=${encodeURIComponent(
      this.model
    )}&encoding=linear16&sample_rate=${this.sampleRate}`;

    const ws = this.wsFactory(url, ['token', tempToken]);
    ws.binaryType = 'arraybuffer';

    let isStopped = false;
    let nextPlayTime = 0;
    let hasStartedPlayback = false;
    const scheduledSources: AudioBufferSourceNode[] = [];
    let finishResolve: () => void;
    let finishReject: (err: unknown) => void;
    let isSocketFlushed = false;

    const finished = new Promise<void>((resolve, reject) => {
      finishResolve = resolve;
      finishReject = reject;
    });

    const cleanup = () => {
      isStopped = true;
      while (scheduledSources.length > 0) {
        const s = scheduledSources.pop();
        if (s) {
          try {
            s.stop();
            s.disconnect();
          } catch {
            // Safe ignore
          }
        }
      }

      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'Interrupt' }));
          }
          ws.close();
        } catch {
          // Safe ignore
        }
      }
    };

    const stop = () => {
      cleanup();
      finishResolve?.();
    };

    if (signal) {
      signal.addEventListener('abort', stop, { once: true });
    }

    ws.onopen = () => {
      if (isStopped) return;
      try {
        ws.send(JSON.stringify({ type: 'Speak', text: targetText }));
        ws.send(JSON.stringify({ type: 'Flush' }));
      } catch (sendErr) {
        cleanup();
        finishReject?.(sendErr);
      }
    };

    ws.onmessage = (event: MessageEvent) => {
      if (isStopped) return;

      // 1. Binary frames contain Linear16 PCM chunks
      if (event.data instanceof ArrayBuffer) {
        if (event.data.byteLength === 0) return;

        try {
          const chunkBuffer = pcmToAudioBuffer(event.data, audioCtx, this.sampleRate);

          const source = audioCtx.createBufferSource();
          source.buffer = chunkBuffer;
          source.connect(analyser);

          const now = audioCtx.currentTime;
          const startTime = Math.max(now, nextPlayTime);
          source.start(startTime);
          nextPlayTime = startTime + chunkBuffer.duration;

          scheduledSources.push(source);

          if (!hasStartedPlayback) {
            hasStartedPlayback = true;
            onPlaybackStarted?.();
          }

          source.onended = () => {
            const idx = scheduledSources.indexOf(source);
            if (idx !== -1) scheduledSources.splice(idx, 1);

            if (isSocketFlushed && scheduledSources.length === 0) {
              cleanup();
              finishResolve?.();
            }
          };
        } catch (audioErr) {
          console.warn('[Flux TTS] Audio scheduling error:', audioErr);
        }
        return;
      }

      // 2. Text frames contain protocol metadata
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'Flushed') {
            isSocketFlushed = true;
            if (scheduledSources.length === 0 && hasStartedPlayback) {
              cleanup();
              finishResolve?.();
            }
          } else if (msg.type === 'Error') {
            console.error('[Flux TTS] Upstream error message:', msg);
            cleanup();
            finishReject?.(new Error(msg.message || 'Flux TTS streaming error'));
          } else if (msg.type === 'Warning') {
            console.warn('[Flux TTS] Upstream warning:', msg);
          }
        } catch {
          // Safe ignore non-JSON messages
        }
      }
    };

    ws.onerror = (errEvent) => {
      if (isStopped) return;
      console.warn('[Flux TTS] WebSocket connection error:', errEvent);
      cleanup();
      finishReject?.(new Error('Flux TTS WebSocket connection error'));
    };

    ws.onclose = (closeEvent) => {
      if (isStopped) return;
      if (closeEvent.code === 1008 || closeEvent.code === 429) {
        cleanup();
        finishReject?.(new Error('Flux TTS connection closed: Rate limit exceeded (429)'));
        return;
      }

      if (isSocketFlushed && scheduledSources.length === 0) {
        cleanup();
        finishResolve?.();
      } else if (!hasStartedPlayback && !isStopped) {
        cleanup();
        finishReject?.(new Error(`Flux TTS socket closed unexpectedly (${closeEvent.code})`));
      }
    };

    return { stop, finished };
  }

  /**
   * Non-streaming or REST fallback synthesis.
   * Returns a complete decoded AudioBuffer.
   */
  async synthesizeSpeech(
    requestedText: string,
    audioCtx: AudioContext,
    signal?: AbortSignal
  ): Promise<AudioBuffer> {
    const rawTarget = requestedText?.trim() || '';
    let targetText = normalizeTextForSpeech(rawTarget);
    if (targetText.length > this.maxTextLength) {
      targetText = targetText.slice(0, this.maxTextLength);
    }

    const isDev = Boolean(
      (typeof import.meta !== 'undefined' &&
        (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) ||
        (typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production')
    );

    // 1. Dev mode: Vite middleware with provider=flux
    if (isDev && typeof fetch !== 'undefined') {
      try {
        const url = `/api/tts?provider=flux&model=${encodeURIComponent(
          this.model
        )}&text=${encodeURIComponent(targetText)}`;
        const res = await fetch(url, { signal });
        if (res.ok) {
          const arrayBuffer = await res.arrayBuffer();
          if (arrayBuffer && arrayBuffer.byteLength > 0) {
            const contentType = res.headers.get('content-type') || '';
            if (contentType.includes('audio/wav') || contentType.includes('audio/mpeg')) {
              return await audioCtx.decodeAudioData(arrayBuffer);
            }
            return pcmToAudioBuffer(arrayBuffer, audioCtx, this.sampleRate);
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        console.warn('[Flux TTS] Dev REST fallback failed:', err);
      }
    }

    // 2. Production serverless: Supabase Edge Function tts-synthesize
    try {
      let invokeFn = this.invokeEdge;
      if (!invokeFn && typeof window !== 'undefined') {
        const { supabase } = await import('@/lib/supabase');
        invokeFn = (name, payload) =>
          supabase.functions.invoke(name, {
            method: 'POST',
            body: payload as Record<string, unknown>,
          });
      }

      if (invokeFn) {
        const { data, error } = await invokeFn('tts-synthesize', {
          text: targetText,
          provider: 'flux',
          model: this.model,
          sampleRate: this.sampleRate,
        });

        if (!error && data) {
          let arrayBuffer: ArrayBuffer | null = null;
          if (data instanceof ArrayBuffer) {
            arrayBuffer = data;
          } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
            arrayBuffer = await data.arrayBuffer();
          }

          if (arrayBuffer && arrayBuffer.byteLength > 0) {
            return pcmToAudioBuffer(arrayBuffer, audioCtx, this.sampleRate);
          }
        }
      }
    } catch (edgeErr) {
      if (signal?.aborted) throw edgeErr;
      console.warn('[Flux TTS] Edge Function tts-synthesize failed:', edgeErr);
    }

    throw new Error('Flux TTS synthesis endpoint unavailable.');
  }
}
