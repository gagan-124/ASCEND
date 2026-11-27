import { useState, useRef, useCallback, useEffect } from 'react';

export type DeepgramSTTConnectionState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'fallback'
  | 'reconnecting'
  | 'unavailable'
  | 'finalizing';

export interface DeepgramAlternative {
  transcript: string;
  confidence?: number;
  words?: Array<{ word: string; start: number; end: number; confidence: number }>;
}

export interface DeepgramChannel {
  alternatives: DeepgramAlternative[];
}

export interface DeepgramMessage {
  type?: string;
  is_final?: boolean;
  speech_final?: boolean;
  channel?: DeepgramChannel;
  duration?: number;
  start?: number;
  metadata?: Record<string, unknown>;
}

export interface DeepgramTokenResponse {
  token: string;
  expiresIn: number;
  model: string;
  url: string;
}

export interface TranscriptStateResult {
  final: string;
  interim: string;
  combined: string;
  hasChanges: boolean;
  isFinal: boolean;
}

export interface BrowserSpeechRecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal?: boolean;
      [index: number]: {
        transcript: string;
      };
    };
  };
}

export interface BrowserSpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognitionInstance;

/**
 * Pure state accumulator for Deepgram real-time streaming transcripts.
 * Guarantees zero text duplication, handles interim replacement, flushes on question submission,
 * and isolates events by session token so stale WebSocket events cannot contaminate subsequent questions.
 */
export class DeepgramTranscriptAccumulator {
  private accumulatedFinal = '';
  private interimText = '';
  private flushedInterimText = '';
  private sessionToken = 0;

  getFinal(): string {
    return this.accumulatedFinal;
  }

  getInterim(): string {
    return this.interimText;
  }

  getCombined(): string {
    if (!this.interimText) return this.accumulatedFinal;
    if (!this.accumulatedFinal) return this.interimText;
    return `${this.accumulatedFinal} ${this.interimText}`;
  }

  getSessionToken(): number {
    return this.sessionToken;
  }

  startNewSession(): number {
    this.interimText = '';
    this.flushedInterimText = '';
    this.sessionToken += 1;
    return this.sessionToken;
  }

  reset(): void {
    this.accumulatedFinal = '';
    this.interimText = '';
    this.flushedInterimText = '';
    this.sessionToken += 1;
  }

  setManualTranscript(text: string): void {
    this.accumulatedFinal = text;
    this.interimText = '';
    this.flushedInterimText = '';
  }

  flushInterim(): { flushedText: string; finalTranscript: string } {
    const pendingText = this.interimText.trim();
    if (pendingText) {
      const separator =
        this.accumulatedFinal && !this.accumulatedFinal.endsWith(' ') ? ' ' : '';
      this.accumulatedFinal += separator + pendingText;
      this.flushedInterimText = pendingText;
      this.interimText = '';
      return { flushedText: pendingText, finalTranscript: this.accumulatedFinal };
    }
    return { flushedText: '', finalTranscript: this.accumulatedFinal };
  }

  processMessage(msg: DeepgramMessage, token: number): TranscriptStateResult {
    // Drop late events belonging to obsolete session instances
    if (token !== this.sessionToken) {
      return {
        final: this.accumulatedFinal,
        interim: this.interimText,
        combined: this.getCombined(),
        hasChanges: false,
        isFinal: false,
      };
    }

    const transcriptRaw = msg.channel?.alternatives?.[0]?.transcript || '';
    const transcript = transcriptRaw.trim();
    const isFinal = Boolean(msg.is_final);

    let hasChanges = false;

    if (!isFinal) {
      // Interim streaming text: updates candidate live preview without committing to final
      if (transcript !== this.interimText) {
        this.interimText = transcript;
        hasChanges = true;
      }
    } else {
      // Finalized segment: commit to accumulated final
      if (transcript) {
        hasChanges = true;
        if (this.flushedInterimText) {
          const flushed = this.flushedInterimText;
          this.flushedInterimText = '';

          if (this.accumulatedFinal.endsWith(flushed)) {
            // Replace interim with authoritative finalized segment
            const base = this.accumulatedFinal
              .slice(0, this.accumulatedFinal.length - flushed.length)
              .trimEnd();
            const sep = base ? ' ' : '';
            this.accumulatedFinal = base + sep + transcript;
          } else if (transcript.toLowerCase().startsWith(flushed.toLowerCase())) {
            const remainder = transcript.slice(flushed.length).trim();
            if (remainder) {
              const sep =
                this.accumulatedFinal && !this.accumulatedFinal.endsWith(' ') ? ' ' : '';
              this.accumulatedFinal += sep + remainder;
            }
          } else if (transcript !== flushed) {
            const sep =
              this.accumulatedFinal && !this.accumulatedFinal.endsWith(' ') ? ' ' : '';
            this.accumulatedFinal += sep + transcript;
          }
        } else {
          const sep =
            this.accumulatedFinal && !this.accumulatedFinal.endsWith(' ') ? ' ' : '';
          this.accumulatedFinal += sep + transcript;
        }
      }

      if (this.interimText) {
        this.interimText = '';
        hasChanges = true;
      }
    }

    return {
      final: this.accumulatedFinal,
      interim: this.interimText,
      combined: this.getCombined(),
      hasChanges,
      isFinal: isFinal && !this.interimText,
    };
  }
}

export interface DeepgramCoordinatorOptions {
  stream?: MediaStream | null;
  isMicMuted?: boolean;
  language?: string;
  model?: string;
  getToken?: () => Promise<DeepgramTokenResponse>;
  webSocketFactory?: (url: string, protocols?: string | string[]) => WebSocket;
  mediaRecorderFactory?: (stream: MediaStream, options?: MediaRecorderOptions) => MediaRecorder;
  onTranscriptChange?: (result: TranscriptStateResult) => void;
  onConnectionStateChange?: (state: DeepgramSTTConnectionState) => void;
  onError?: (error: string) => void;
}

/**
 * Production coordinator managing Deepgram WebSocket connection, temporary token lifecycle,
 * MediaRecorder audio streaming, and automatic reconnection. Decoupled from React for testing.
 */
export class DeepgramCoordinator {
  private accumulator: DeepgramTranscriptAccumulator;
  private ws: WebSocket | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private browserRecognition: BrowserSpeechRecognitionInstance | null = null;
  private connectionState: DeepgramSTTConnectionState = 'idle';
  private currentToken = 0;
  private isIntentionalStop = true;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 3;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedToken: { token: string; url: string; expiresAt: number } | null = null;
  private options: DeepgramCoordinatorOptions;

  constructor(options: DeepgramCoordinatorOptions = {}, accumulator?: DeepgramTranscriptAccumulator) {
    this.options = options;
    this.accumulator = accumulator || new DeepgramTranscriptAccumulator();
  }

  getAccumulator(): DeepgramTranscriptAccumulator {
    return this.accumulator;
  }

  getConnectionState(): DeepgramSTTConnectionState {
    return this.connectionState;
  }

  getCurrentToken(): number {
    return this.currentToken;
  }

  updateOptions(newOptions: Partial<DeepgramCoordinatorOptions>): void {
    const prevStream = this.options.stream;
    const prevMuted = this.options.isMicMuted;
    this.options = { ...this.options, ...newOptions };

    // If stream changed or mute toggled while actively listening, update recorder
    if (this.connectionState === 'listening' && (prevStream !== this.options.stream || prevMuted !== this.options.isMicMuted)) {
      if (this.options.isMicMuted) {
        this.pauseMediaRecorder();
      } else {
        this.resumeMediaRecorder();
      }
    } else if (this.connectionState === 'fallback') {
      if (this.options.isMicMuted) {
        this.stopBrowserFallback();
      } else if (!this.browserRecognition && !this.isIntentionalStop) {
        this.startBrowserFallback();
      }
    }
  }

  private setConnectionState(state: DeepgramSTTConnectionState): void {
    if (this.connectionState !== state) {
      this.connectionState = state;
      this.options.onConnectionStateChange?.(state);
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async fetchValidToken(): Promise<{ token: string; url: string }> {
    const now = Date.now();
    // Re-use cached token if it has at least 30 seconds of life remaining
    if (this.cachedToken && this.cachedToken.expiresAt - now > 30_000) {
      return { token: this.cachedToken.token, url: this.cachedToken.url };
    }

    const tokenFetcher = this.options.getToken;
    if (!tokenFetcher) {
      throw new Error('Speech recognition token service is not configured.');
    }
    const data = await tokenFetcher();

    const expiresAt = now + (data.expiresIn ? data.expiresIn * 1000 : 120_000);
    this.cachedToken = {
      token: data.token,
      url: data.url || 'wss://api.deepgram.com/v1/listen',
      expiresAt,
    };

    return { token: this.cachedToken.token, url: this.cachedToken.url };
  }

  async startListening(): Promise<void> {
    this.clearReconnectTimer();
    this.isIntentionalStop = false;
    this.reconnectAttempts = 0;

    // Start a new session on accumulator (preserves accumulatedFinal, increments token)
    this.currentToken = this.accumulator.startNewSession();

    await this.connectAndStream();
  }

  private async connectAndStream(): Promise<void> {
    this.setConnectionState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    try {
      // 1. Obtain temporary token
      const { token, url } = await this.fetchValidToken();

      if (this.isIntentionalStop) return;

      // 2. Build WebSocket URL with parameters
      const model = this.options.model || 'nova-3';
      const language = this.options.language || 'en-US';
      const queryParams = new URLSearchParams({
        model,
        language,
        smart_format: 'true',
        interim_results: 'true',
      });

      const fullWsUrl = `${url}?${queryParams.toString()}`;

      // 3. Connect via WebSocket with token as subprotocol
      // Browser standard: new WebSocket(url, ['token', tempToken])
      const wsFactory =
        this.options.webSocketFactory ||
        ((u, protocols) => new WebSocket(u, protocols));

      const ws = wsFactory(fullWsUrl, ['token', token]);
      this.ws = ws;

      const activeToken = this.currentToken;

      ws.onopen = () => {
        if (this.isIntentionalStop || this.ws !== ws) {
          try {
            ws.close();
          } catch {
            // Safe ignore
          }
          return;
        }

        this.reconnectAttempts = 0;
        this.setConnectionState('listening');

        // Start streaming candidate microphone audio
        this.startMediaRecorder(ws);
      };

      ws.onmessage = (event: MessageEvent) => {
        if (this.ws !== ws || this.isIntentionalStop) return;

        try {
          const raw = typeof event.data === 'string' ? event.data : '';
          if (!raw) return;

          const msg: DeepgramMessage = JSON.parse(raw);
          if (msg.type === 'Results' || msg.channel) {
            const res = this.accumulator.processMessage(msg, activeToken);
            if (res.hasChanges) {
              this.options.onTranscriptChange?.(res);
            }
          }
        } catch {
          // Ignore unparseable or metadata messages
        }
      };

      ws.onerror = () => {
        // Logged or handled in onclose
      };

      ws.onclose = () => {
        this.stopMediaRecorder();

        if (this.ws === ws) {
          this.ws = null;
        }

        if (this.isIntentionalStop) {
          this.setConnectionState('idle');
          return;
        }

        // Handle unexpected disconnect & automatic reconnection
        if (this.reconnectAttempts < this.maxReconnectAttempts) {
          this.reconnectAttempts += 1;
          this.setConnectionState('reconnecting');
          this.clearReconnectTimer();
          const backoffDelay = Math.min(1000 * 2 ** (this.reconnectAttempts - 1), 4000);
          this.reconnectTimer = setTimeout(() => {
            if (!this.isIntentionalStop) {
              this.connectAndStream().catch((err) => {
                console.error('[DeepgramSTT] Reconnection failed:', err);
                this.setConnectionState('unavailable');
                this.options.onError?.(
                  'Transcription service connection interrupted. Click Retry to reconnect.'
                );
              });
            }
          }, backoffDelay);
        } else {
          this.setConnectionState('unavailable');
          this.options.onError?.(
            'Speech-to-text service is temporarily unavailable. Click Retry to reconnect.'
          );
        }
      };
    } catch (err) {
      console.error('[DeepgramSTT] Failed to initialize transcription session:', err);
      this.stopMediaRecorder();
      this.ws = null;

      // When Deepgram service is unreachable, attempt explicit browser speech fallback
      const fallbackSuccess = this.startBrowserFallback();
      if (!fallbackSuccess) {
        this.setConnectionState('unavailable');
        const msg = err instanceof Error ? err.message : 'Failed to connect to transcription service.';
        this.options.onError?.(msg);
      }
    }
  }

  private startBrowserFallback(): boolean {
    if (typeof window === 'undefined') return false;
    const windowWithSpeech = window as unknown as {
      SpeechRecognition?: BrowserSpeechRecognitionConstructor;
      webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
    };
    const SpeechRecognition =
      windowWithSpeech.SpeechRecognition || windowWithSpeech.webkitSpeechRecognition;

    if (!SpeechRecognition) return false;

    try {
      this.stopBrowserFallback();
      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = this.options.language || 'en-US';

      const activeToken = this.currentToken;

      recognition.onresult = (event: BrowserSpeechRecognitionEvent) => {
        if (this.isIntentionalStop) return;
        let interimStr = '';
        let finalStr = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const trans = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            finalStr += (finalStr ? ' ' : '') + trans;
          } else {
            interimStr += trans;
          }
        }

        if (finalStr) {
          const res = this.accumulator.processMessage(
            {
              type: 'Results',
              is_final: true,
              channel: { alternatives: [{ transcript: finalStr }] },
            },
            activeToken
          );
          if (res.hasChanges) {
            this.options.onTranscriptChange?.(res);
          }
        }

        if (interimStr) {
          const res = this.accumulator.processMessage(
            {
              type: 'Results',
              is_final: false,
              channel: { alternatives: [{ transcript: interimStr }] },
            },
            activeToken
          );
          if (res.hasChanges) {
            this.options.onTranscriptChange?.(res);
          }
        }
      };

      recognition.onerror = (e: { error: string }) => {
        if (e.error === 'no-speech') return;
        console.warn('[DeepgramSTT Fallback] Browser speech recognition error:', e.error);
      };

      recognition.onend = () => {
        if (!this.isIntentionalStop && this.connectionState === 'fallback') {
          try {
            recognition.start();
          } catch {
            // Safe ignore if already active or restarting
          }
        }
      };

      recognition.start();
      this.browserRecognition = recognition;
      this.setConnectionState('fallback');
      return true;
    } catch (err) {
      console.warn('[DeepgramSTT Fallback] Failed to initialize browser SpeechRecognition:', err);
      return false;
    }
  }

  private stopBrowserFallback(): void {
    if (this.browserRecognition) {
      try {
        this.browserRecognition.onend = null;
        this.browserRecognition.onerror = null;
        this.browserRecognition.onresult = null;
        this.browserRecognition.stop();
      } catch {
        // Safe ignore
      }
      this.browserRecognition = null;
    }
  }

  private startMediaRecorder(ws: WebSocket): void {
    this.stopMediaRecorder();

    const stream = this.options.stream;
    const audioTracks = stream ? stream.getAudioTracks() : [];
    if (audioTracks.length === 0) {
      console.warn('[DeepgramSTT] No active audio tracks available to stream.');
      return;
    }

    try {
      // Create dedicated audio stream referencing existing tracks without re-calling getUserMedia
      const audioStream =
        typeof MediaStream !== 'undefined'
          ? new MediaStream(audioTracks)
          : (stream as unknown as MediaStream);

      let options: MediaRecorderOptions = {};
      if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
        if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
          options = { mimeType: 'audio/webm;codecs=opus' };
        } else if (MediaRecorder.isTypeSupported('audio/webm')) {
          options = { mimeType: 'audio/webm' };
        }
      }

      const recorderFactory =
        this.options.mediaRecorderFactory ||
        ((s, opt) => new MediaRecorder(s, opt));

      const recorder = recorderFactory(audioStream, options);
      this.mediaRecorder = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (
          event.data &&
          event.data.size > 0 &&
          ws.readyState === WebSocket.OPEN &&
          !this.options.isMicMuted
        ) {
          try {
            ws.send(event.data);
          } catch (e) {
            console.error('[DeepgramSTT] Error sending audio blob chunk:', e);
          }
        }
      };

      // 250ms chunks provide responsive live streaming while avoiding high packet overhead
      recorder.start(250);
    } catch (err) {
      console.error('[DeepgramSTT] Failed to initialize MediaRecorder for audio streaming:', err);
    }
  }

  private pauseMediaRecorder(): void {
    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
      try {
        this.mediaRecorder.pause();
      } catch {
        // Safe ignore
      }
    }
  }

  private resumeMediaRecorder(): void {
    if (this.mediaRecorder && this.mediaRecorder.state === 'paused') {
      try {
        this.mediaRecorder.resume();
      } catch {
        // Safe ignore
      }
    }
  }

  private stopMediaRecorder(): void {
    if (this.mediaRecorder) {
      try {
        if (this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
        }
      } catch {
        // Safe ignore
      }
      this.mediaRecorder = null;
    }
  }

  stopListening(): string {
    this.clearReconnectTimer();
    this.isIntentionalStop = true;
    this.setConnectionState('finalizing');

    // 1. Synchronously flush any pending interim speech so no spoken words are lost
    const { flushedText, finalTranscript } = this.accumulator.flushInterim();
    if (flushedText) {
      this.options.onTranscriptChange?.({
        final: finalTranscript,
        interim: '',
        combined: finalTranscript,
        hasChanges: true,
        isFinal: true,
      });
    }

    // 2. Stop audio recording & browser fallback
    this.stopMediaRecorder();
    this.stopBrowserFallback();

    // 3. Gracefully close WebSocket
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'CloseStream' }));
        }
        this.ws.close();
      } catch {
        // Safe ignore
      }
      this.ws = null;
    }

    this.setConnectionState('idle');
    return finalTranscript;
  }

  resetTranscript(): void {
    this.accumulator.reset();
    this.options.onTranscriptChange?.({
      final: '',
      interim: '',
      combined: '',
      hasChanges: true,
      isFinal: true,
    });
  }

  setManualTranscript(text: string): void {
    this.accumulator.setManualTranscript(text);
    this.options.onTranscriptChange?.({
      final: text,
      interim: '',
      combined: text,
      hasChanges: true,
      isFinal: true,
    });
  }

  abort(): void {
    this.clearReconnectTimer();
    this.isIntentionalStop = true;
    this.stopMediaRecorder();
    this.stopBrowserFallback();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Safe ignore
      }
      this.ws = null;
    }
    this.setConnectionState('idle');
  }

  retry(): void {
    this.stopBrowserFallback();
    this.startListening().catch((err) => {
      console.error('[DeepgramSTT] Retry failed:', err);
    });
  }
}

export interface UseDeepgramSTTOptions {
  stream?: MediaStream | null;
  isMicMuted?: boolean;
  language?: string;
  model?: string;
  getToken?: () => Promise<DeepgramTokenResponse>;
  onResult?: (combined: string, isFinal: boolean, interim: string) => void;
  onError?: (error: string) => void;
}

/**
 * Authoritative React hook for Deepgram real-time speech-to-text.
 * Reuses existing audio tracks, manages temporary session tokens, provides live interim and finalized
 * transcript states, and exposes connection state indicators for the UI.
 */
export function useDeepgramSTT(options: UseDeepgramSTTOptions = {}) {
  const {
    stream,
    isMicMuted = false,
    language = 'en-US',
    model = 'nova-3',
    getToken,
    onResult,
    onError,
  } = options;

  const [connectionState, setConnectionState] = useState<DeepgramSTTConnectionState>('idle');
  const [transcript, setTranscript] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);

  const onResultRef = useRef(onResult);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onResultRef.current = onResult;
  }, [onResult]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const coordinatorRef = useRef<DeepgramCoordinator | null>(null);

  if (!coordinatorRef.current) {
    coordinatorRef.current = new DeepgramCoordinator({
      stream,
      isMicMuted,
      language,
      model,
      getToken,
      onConnectionStateChange: (state) => {
        setConnectionState(state);
      },
      onTranscriptChange: (res) => {
        setTranscript(res.final);
        setInterimTranscript(res.interim);
        onResultRef.current?.(res.combined, res.isFinal, res.interim);
      },
      onError: (err) => {
        setError(err);
        onErrorRef.current?.(err);
      },
    });
  }

  // Synchronize options with coordinator
  useEffect(() => {
    coordinatorRef.current?.updateOptions({
      stream,
      isMicMuted,
      language,
      model,
      getToken,
      onError: (err) => {
        setError(err);
        onErrorRef.current?.(err);
      },
    });
  }, [stream, isMicMuted, language, model, getToken]);

  const startListening = useCallback(async () => {
    setError(null);
    await coordinatorRef.current?.startListening();
  }, []);

  const stopListening = useCallback((): string => {
    return coordinatorRef.current?.stopListening() || '';
  }, []);

  const resetTranscript = useCallback(() => {
    coordinatorRef.current?.resetTranscript();
    setTranscript('');
    setInterimTranscript('');
  }, []);

  const setManualTranscript = useCallback((text: string) => {
    coordinatorRef.current?.setManualTranscript(text);
    setTranscript(text);
    setInterimTranscript('');
  }, []);

  const retry = useCallback(() => {
    setError(null);
    coordinatorRef.current?.retry();
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      coordinatorRef.current?.abort();
    };
  }, []);

  return {
    connectionState,
    isListening: connectionState === 'listening' || connectionState === 'fallback',
    transcript,
    interimTranscript,
    combinedTranscript: interimTranscript
      ? transcript
        ? `${transcript} ${interimTranscript}`
        : interimTranscript
      : transcript,
    error,
    startListening,
    stopListening,
    resetTranscript,
    setTranscript: setManualTranscript,
    retry,
  };
}
