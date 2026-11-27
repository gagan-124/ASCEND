import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveTTSConfig,
  DEFAULT_FLUX_MODEL,
  DEFAULT_AURA_MODEL,
  AURA_ORPHEUS_MODEL,
  setTestingAuraModel,
  MAX_TTS_TEXT_LENGTH,
} from '../../src/features/interview/hooks/ttsProviders/config.ts';
import { createConfiguredTTSProvider } from '../../src/features/interview/hooks/ttsProviders/index.ts';
import {
  DeepgramFluxTTSProvider,
  pcmToAudioBuffer,
} from '../../src/features/interview/hooks/ttsProviders/deepgramFluxProvider.ts';
import { DeepgramAuraTTSProvider } from '../../src/features/interview/hooks/ttsProviders/deepgramAuraProvider.ts';

function createMockLocalStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

const sleep = (ms) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));

// Mock MockWebSocket for simulating Deepgram /v2/speak server protocol
class MockFluxWebSocket {
  static instances = [];

  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.sentMessages = [];
    this.readyState = 0; // CONNECTING
    this.binaryType = 'blob';
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    MockFluxWebSocket.instances.push(this);

    // Simulate async open
    globalThis.setTimeout(() => {
      this.readyState = 1; // OPEN
      this.onopen?.({});
    }, 5);
  }

  send(data) {
    this.sentMessages.push(data);
  }

  close(code = 1000, reason = '') {
    this.readyState = 3; // CLOSED
    this.onclose?.({ code, reason });
  }

  // Test helper: simulate server sending audio binary chunk
  simulateAudioChunk(byteLength = 480) {
    const buffer = new ArrayBuffer(byteLength);
    const view = new Int16Array(buffer);
    for (let i = 0; i < view.length; i++) {
      view[i] = Math.round(Math.sin(i / 10) * 16000);
    }
    this.onmessage?.({ data: buffer });
  }

  // Test helper: simulate server JSON message
  simulateServerMessage(msgObj) {
    this.onmessage?.({ data: JSON.stringify(msgObj) });
  }
}

// Mock Web Audio Context for audio scheduling inspection
class MockAudioBufferSource {
  constructor() {
    this.buffer = null;
    this.playbackRate = { value: 1.0 };
    this.startedAt = null;
    this.stopped = false;
    this.disconnected = false;
    this.onended = null;
  }

  connect() {}
  disconnect() {
    this.disconnected = true;
  }
  start(when) {
    this.startedAt = when;
  }
  stop() {
    this.stopped = true;
    this.onended?.();
  }
}

class MockAudioContext {
  constructor() {
    this.currentTime = 0;
    this.state = 'running';
    this.createdSources = [];
  }

  createBuffer(channels, length, sampleRate) {
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      data: new Float32Array(length),
      copyToChannel(src) {
        this.data.set(src);
      },
    };
  }

  createBufferSource() {
    const src = new MockAudioBufferSource();
    this.createdSources.push(src);
    return src;
  }

  createAnalyser() {
    return {
      fftSize: 256,
      smoothingTimeConstant: 0.8,
      frequencyBinCount: 128,
      connect() {},
      disconnect() {},
      getByteFrequencyData(arr) {
        arr.fill(42);
      },
    };
  }
}

describe('Deepgram Flux TTS Provider & Configuration', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    MockFluxWebSocket.instances = [];
    globalThis.window = {
      location: { search: '' },
      localStorage: createMockLocalStorage(),
    };
  });

  after(() => {
    if (originalWindow !== undefined) {
      globalThis.window = originalWindow;
    } else {
      delete globalThis.window;
    }
  });

  describe('1. Configuration & Default Precedence', () => {
    it('defaults strictly to Aura-2 when no custom configuration is provided', () => {
      const config = resolveTTSConfig();
      assert.equal(config.provider, 'aura', 'Provider must default strictly to Aura-2');
      assert.equal(config.auraModel, DEFAULT_AURA_MODEL);
      assert.equal(config.fluxModel, DEFAULT_FLUX_MODEL);

      const provider = createConfiguredTTSProvider();
      assert.equal(provider.id, 'aura', 'Provider instance must be Aura by default');
      assert.equal(provider instanceof DeepgramAuraTTSProvider, true);
    });

    it('creates DeepgramFluxTTSProvider when provider is set to flux', () => {
      const provider = createConfiguredTTSProvider({ provider: 'flux' });
      assert.equal(provider.id, 'flux', 'Provider instance must be Flux');
      assert.equal(provider instanceof DeepgramFluxTTSProvider, true);
    });

    it('honors maxTextLength boundary of 2000 characters', () => {
      const config = resolveTTSConfig();
      assert.equal(config.maxTextLength, MAX_TTS_TEXT_LENGTH);
      assert.equal(config.maxTextLength, 2000);
    });
  });

  describe('2. Linear16 PCM Decoding (pcmToAudioBuffer)', () => {
    it('converts raw 16-bit signed PCM buffer to normalized Float32 AudioBuffer', () => {
      const mockCtx = new MockAudioContext();
      const pcmBytes = new Int16Array([0, 16384, 32767, -16384, -32768]).buffer;

      const audioBuffer = pcmToAudioBuffer(pcmBytes, mockCtx, 24000);
      assert.equal(audioBuffer.sampleRate, 24000);
      assert.equal(audioBuffer.length, 5);

      const floatData = audioBuffer.data;
      assert.equal(floatData[0], 0);
      assert.ok(Math.abs(floatData[1] - 0.5) < 0.001, '16384 should normalize to ~0.5');
      assert.ok(Math.abs(floatData[2] - 1.0) < 0.001, '32767 should normalize to ~1.0');
      assert.ok(Math.abs(floatData[3] - (-0.5)) < 0.001, '-16384 should normalize to ~-0.5');
      assert.ok(Math.abs(floatData[4] - (-1.0)) < 0.001, '-32768 should normalize to -1.0');
    });
  });

  describe('3. WebSocket Protocol & Streaming Flow (/v2/speak)', () => {
    it('connects to /v2/speak with temporary token in subprotocol without exposing permanent keys', async () => {
      const mockCtx = new MockAudioContext();
      const analyser = mockCtx.createAnalyser();

      let tokenRequested = false;
      const mockGetToken = async () => {
        tokenRequested = true;
        return { token: 'mock-temp-jwt-token-999', expiresIn: 120 };
      };

      const provider = new DeepgramFluxTTSProvider({
        model: 'flux-haley-en',
        getToken: mockGetToken,
        webSocketFactory: (u, p) => new MockFluxWebSocket(u, p),
      });

      const handlePromise = provider.streamSpeech(
        'Welcome to your interview.',
        mockCtx,
        analyser
      );

      // Wait for async token resolution and WebSocket open
      for (let i = 0; i < 20; i++) {
        if (MockFluxWebSocket.instances.length > 0 && MockFluxWebSocket.instances[0].sentMessages.length >= 2) break;
        await sleep(5);
      }

      assert.equal(tokenRequested, true, 'Temporary token must be requested');
      assert.equal(MockFluxWebSocket.instances.length, 1);

      const ws = MockFluxWebSocket.instances[0];
      assert.ok(ws.url.includes('/v2/speak'), 'URL must target /v2/speak endpoint');
      assert.ok(ws.url.includes('model=flux-haley-en'), 'URL must include flux model');
      assert.ok(ws.url.includes('encoding=linear16'), 'URL must request linear16 PCM');
      assert.ok(ws.url.includes('sample_rate=24000'), 'URL must specify 24000Hz sample rate');
      assert.deepEqual(ws.protocols, ['token', 'mock-temp-jwt-token-999'], 'Token must be passed in subprotocol');

      // Verify Speak and Flush were sent upon open
      assert.equal(ws.sentMessages.length, 2);
      const msg1 = JSON.parse(ws.sentMessages[0]);
      assert.equal(msg1.type, 'Speak');
      assert.equal(msg1.text, 'Welcome to your interview.');

      const msg2 = JSON.parse(ws.sentMessages[1]);
      assert.equal(msg2.type, 'Flush');

      const handle = await handlePromise;
      handle.stop();
    });

    it('streams audio chunks progressively and fires onPlaybackStarted on first chunk', async () => {
      const mockCtx = new MockAudioContext();
      const analyser = mockCtx.createAnalyser();

      const provider = new DeepgramFluxTTSProvider({
        getToken: async () => ({ token: 'mock-jwt', expiresIn: 120 }),
        webSocketFactory: (u, p) => new MockFluxWebSocket(u, p),
      });

      let playbackStartedFired = false;
      const handle = await provider.streamSpeech(
        'Testing progressive audio streaming.',
        mockCtx,
        analyser,
        undefined,
        () => {
          playbackStartedFired = true;
        }
      );

      await sleep(10);
      const ws = MockFluxWebSocket.instances[0];

      // Simulate first binary audio chunk arriving
      assert.equal(playbackStartedFired, false);
      ws.simulateAudioChunk(960);

      assert.equal(playbackStartedFired, true, 'onPlaybackStarted must fire immediately on first chunk');
      assert.equal(mockCtx.createdSources.length, 1);
      assert.equal(mockCtx.createdSources[0].startedAt, 0, 'First chunk starts immediately at 0');

      // Simulate second chunk arriving: should be scheduled back-to-back
      ws.simulateAudioChunk(960);
      assert.equal(mockCtx.createdSources.length, 2);
      assert.ok(mockCtx.createdSources[1].startedAt > 0, 'Second chunk scheduled after first chunk duration');

      // Simulate flush confirmation from server
      ws.simulateServerMessage({ type: 'Flushed', sequence_id: 1 });

      // Simulate sources finishing playback
      mockCtx.createdSources[0].stop();
      mockCtx.createdSources[1].stop();

      await handle.finished;
    });

    it('instant barge-in / stop sends Interrupt message, halts audio, and closes socket', async () => {
      const mockCtx = new MockAudioContext();
      const analyser = mockCtx.createAnalyser();

      const provider = new DeepgramFluxTTSProvider({
        getToken: async () => ({ token: 'mock-jwt', expiresIn: 120 }),
        webSocketFactory: (u, p) => new MockFluxWebSocket(u, p),
      });

      const handle = await provider.streamSpeech(
        'Question that will be interrupted by user action.',
        mockCtx,
        analyser
      );

      await sleep(10);
      const ws = MockFluxWebSocket.instances[0];
      ws.simulateAudioChunk(960);

      assert.equal(mockCtx.createdSources.length, 1);
      const source = mockCtx.createdSources[0];

      // User interrupts or clicks Replay / Next Question
      handle.stop();

      assert.equal(source.stopped, true, 'Scheduled audio node must be stopped immediately');
      assert.equal(source.disconnected, true, 'Scheduled audio node must be disconnected immediately');

      // Check that Interrupt message was sent to Deepgram server
      const hasInterrupt = ws.sentMessages.some((m) => {
        try {
          return JSON.parse(m).type === 'Interrupt';
        } catch {
          return false;
        }
      });
      assert.equal(hasInterrupt, true, 'Must send Interrupt JSON frame to Deepgram server');
      assert.equal(ws.readyState, 3, 'WebSocket must be closed');
    });
  });

  describe('4. Concurrency, Protection & Error Handling', () => {
    it('truncates oversized text to maxTextLength (2000 chars) to prevent credit exhaustion', async () => {
      const mockCtx = new MockAudioContext();
      const analyser = mockCtx.createAnalyser();

      const provider = new DeepgramFluxTTSProvider({
        maxTextLength: 100, // Reduced limit for test assertion
        getToken: async () => ({ token: 'mock-jwt', expiresIn: 120 }),
        webSocketFactory: (u, p) => new MockFluxWebSocket(u, p),
      });

      const hugeText = 'A'.repeat(500);
      const handle = await provider.streamSpeech(hugeText, mockCtx, analyser);

      await sleep(10);
      const ws = MockFluxWebSocket.instances[0];
      const speakMsg = JSON.parse(ws.sentMessages[0]);

      assert.equal(speakMsg.text.length, 100, 'Text must be capped at maxTextLength');
      handle.stop();
    });

    it('rejects with descriptive error on HTTP 429 / socket 1008 rate limit', async () => {
      const mockCtx = new MockAudioContext();
      const analyser = mockCtx.createAnalyser();

      const provider = new DeepgramFluxTTSProvider({
        getToken: async () => ({ token: 'mock-jwt', expiresIn: 120 }),
        webSocketFactory: (u, p) => new MockFluxWebSocket(u, p),
      });

      const handle = await provider.streamSpeech(
        'Testing rate limit closure.',
        mockCtx,
        analyser
      );

      await sleep(10);
      const ws = MockFluxWebSocket.instances[0];

      // Simulate Deepgram rate limit closure
      ws.close(1008, 'Rate limit exceeded');

      await assert.rejects(handle.finished, /Rate limit exceeded/);
    });

    it('rejects cleanly on WebSocket connection error allowing Web Speech fallback', async () => {
      const mockCtx = new MockAudioContext();
      const analyser = mockCtx.createAnalyser();

      const provider = new DeepgramFluxTTSProvider({
        getToken: async () => ({ token: 'mock-jwt', expiresIn: 120 }),
        webSocketFactory: (u, p) => {
          const ws = new MockFluxWebSocket(u, p);
          globalThis.setTimeout(() => {
            ws.onerror?.(new Error('Connection refused'));
          }, 5);
          return ws;
        },
      });

      const handle = await provider.streamSpeech(
        'Testing network failure.',
        mockCtx,
        analyser
      );

      await assert.rejects(handle.finished, /WebSocket connection error/);
    });
  });

  describe('5. Aura Orpheus Voice Model Selection & Overrides', () => {
    it('verifies exact model ID for Aura Orpheus is aura-orpheus-en and is the default', () => {
      assert.equal(AURA_ORPHEUS_MODEL, 'aura-orpheus-en');
      assert.equal(DEFAULT_AURA_MODEL, 'aura-orpheus-en');
    });

    it('instantiates DeepgramAuraTTSProvider with aura-orpheus-en by default', () => {
      const provider = createConfiguredTTSProvider();
      assert.equal(provider.id, 'aura');
      assert.equal(provider instanceof DeepgramAuraTTSProvider, true);
      assert.equal(provider.model, 'aura-orpheus-en');
      assert.equal(provider.getModel(), 'aura-orpheus-en');
    });

    it('resolves Orpheus when ?voice=orpheus URL parameter is provided', () => {
      globalThis.window.location.search = '?voice=orpheus';
      const config = resolveTTSConfig();
      assert.equal(config.provider, 'aura');
      assert.equal(config.auraModel, 'aura-orpheus-en');

      const provider = createConfiguredTTSProvider();
      assert.equal(provider.id, 'aura');
      assert.equal(provider.model, 'aura-orpheus-en');
    });

    it('resolves Orpheus when ?voice=aura-orpheus-en URL parameter is provided', () => {
      globalThis.window.location.search = '?voice=aura-orpheus-en';
      const config = resolveTTSConfig();
      assert.equal(config.provider, 'aura');
      assert.equal(config.auraModel, 'aura-orpheus-en');
    });

    it('resolves Orpheus when ?aura_model=aura-orpheus-en URL parameter is provided', () => {
      globalThis.window.location.search = '?aura_model=aura-orpheus-en';
      const config = resolveTTSConfig();
      assert.equal(config.provider, 'aura');
      assert.equal(config.auraModel, 'aura-orpheus-en');
    });

    it('normalizes ?aura_model=orpheus to aura-orpheus-en', () => {
      globalThis.window.location.search = '?aura_model=orpheus';
      const config = resolveTTSConfig();
      assert.equal(config.auraModel, 'aura-orpheus-en');
    });

    it('persists and resolves Orpheus via setTestingAuraModel to localStorage', () => {
      setTestingAuraModel('aura-orpheus-en');
      const config = resolveTTSConfig();
      assert.equal(config.auraModel, 'aura-orpheus-en');
    });

    it('persists and normalizes short name orpheus via setTestingAuraModel', () => {
      setTestingAuraModel('orpheus');
      const config = resolveTTSConfig();
      assert.equal(config.auraModel, 'aura-orpheus-en');
    });

    it('preserves default Orpheus aura-orpheus-en when no override is present', () => {
      const config = resolveTTSConfig();
      assert.equal(config.auraModel, 'aura-orpheus-en');
      const provider = createConfiguredTTSProvider();
      assert.equal(provider.model, 'aura-orpheus-en');
    });

    it('allows overriding to Asteria when explicitly configured', () => {
      setTestingAuraModel('aura-asteria-en');
      const config = resolveTTSConfig();
      assert.equal(config.auraModel, 'aura-asteria-en');
      const provider = createConfiguredTTSProvider({ auraModel: config.auraModel });
      assert.equal(provider.model, 'aura-asteria-en');
    });
  });
});
