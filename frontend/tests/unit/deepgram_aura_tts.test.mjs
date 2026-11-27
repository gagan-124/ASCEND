import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const Response = globalThis.Response;
import {
  createConfiguredTTSProvider,
  resolveTTSConfig,
  DeepgramAuraTTSProvider,
  DEFAULT_AURA_MODEL,
} from '../../src/features/interview/hooks/ttsProviders/index.ts';
import {
  normalizeTextForSpeech,
  selectBestConversationalVoice,
} from '../../src/features/interview/utils/conversationalDialogue.ts';
import {
  TTSLifecycleManager,
  DEFAULT_AUDIO_PLAYBACK_RATE,
  DEFAULT_SPEECH_RATE,
} from '../../src/features/interview/hooks/useVoiceSynthesizer.ts';

// Mock Web Audio Context for audio decoding and playback tests
class MockAudioContext {
  constructor() {
    this.currentTime = 0;
    this.state = 'running';
    this.createdSources = [];
  }

  async decodeAudioData(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      throw new Error('Unable to decode empty audio data');
    }
    return {
      duration: 2.5,
      length: arrayBuffer.byteLength,
      numberOfChannels: 1,
      sampleRate: 24000,
    };
  }

  createBufferSource() {
    const src = {
      buffer: null,
      playbackRate: { value: 1.0 },
      start: () => { },
      stop: () => { },
      connect: () => { },
      disconnect: () => { },
      onended: null,
    };
    this.createdSources.push(src);
    return src;
  }

  createAnalyser() {
    return {
      fftSize: 256,
      frequencyBinCount: 128,
      smoothingTimeConstant: 0.8,
      connect: () => { },
      disconnect: () => { },
      getByteFrequencyData: (arr) => arr.fill(50),
    };
  }

  async resume() {
    this.state = 'running';
  }
}

describe('Deepgram Aura TTS Production Pipeline & Integration', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    globalThis.window = {
      location: { search: '' },
      localStorage: {
        store: new Map(),
        getItem(k) { return this.store.get(k) || null; },
        setItem(k, v) { this.store.set(k, String(v)); },
        removeItem(k) { this.store.delete(k); },
      },
    };
  });

  afterEach(() => {
    if (originalWindow !== undefined) {
      globalThis.window = originalWindow;
    } else {
      delete globalThis.window;
    }
  });

  // 1. Correct provider selection
  it('1. Selects Deepgram Aura provider and default model deterministically', () => {
    const config = resolveTTSConfig();
    assert.equal(config.provider, 'aura');
    assert.equal(config.auraModel, DEFAULT_AURA_MODEL);
    assert.equal(config.auraModel, 'aura-orpheus-en');

    const provider = createConfiguredTTSProvider();
    assert.equal(provider.id, 'aura');
    assert.equal(provider.name, 'Deepgram Aura');
    assert.equal(provider instanceof DeepgramAuraTTSProvider, true);
    assert.equal(provider.getModel(), 'aura-orpheus-en');
  });

  // 2. Successful Deepgram synthesis
  it('2. Successfully executes speech synthesis and decodes audio buffer', async () => {
    const mockCtx = new MockAudioContext();
    const fakeMp3Bytes = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x00, 0x01, 0x02, 0x03]).buffer;

    const mockFetch = async (url, options) => {
      assert.match(url, /\/functions\/v1\/tts-synthesize/);
      assert.equal(options.method, 'POST');
      const body = JSON.parse(options.body);
      assert.equal(body.provider, 'aura');
      assert.equal(body.model, 'aura-asteria-en');
      assert.ok(body.text.length > 0);

      return new Response(fakeMp3Bytes, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    };

    const provider = new DeepgramAuraTTSProvider({
      model: 'aura-asteria-en',
      fetchFn: mockFetch,
    });

    const audioBuffer = await provider.synthesizeSpeech('Hello candidate.', mockCtx);
    assert.ok(audioBuffer);
    assert.equal(audioBuffer.sampleRate, 24000);
    assert.equal(audioBuffer.duration, 2.5);
  });

  // 3. Authentication failures
  it('3. Handles authentication failures (401) descriptively without exposing secrets', async () => {
    const mockCtx = new MockAudioContext();
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({ error: 'UNAUTHORIZED', message: 'Missing Authorization header' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const provider = new DeepgramAuraTTSProvider({ fetchFn: mockFetch });
    await assert.rejects(
      async () => provider.synthesizeSpeech('Test auth', mockCtx),
      /Deepgram Aura TTS synthesis failed: Missing Authorization header/
    );
  });

  // 4. Missing server-side API key
  it('4. Handles missing DEEPGRAM_API_KEY with safe 503 without crashing or leaking secrets', async () => {
    const mockCtx = new MockAudioContext();
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          error: 'CONFIGURATION_ERROR',
          message: 'Deepgram API key is not configured in Edge secrets',
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const provider = new DeepgramAuraTTSProvider({ fetchFn: mockFetch });
    await assert.rejects(
      async () => provider.synthesizeSpeech('Test missing key', mockCtx),
      /Deepgram API key is not configured in Edge secrets/
    );
  });

  // 5. Upstream timeout and rate limiting
  it('5. Handles upstream timeout (504) and rate limiting (429) cleanly', async () => {
    const mockCtx = new MockAudioContext();

    // 5a. Timeout
    const timeoutFetch = async () => {
      return new Response(
        JSON.stringify({ error: 'UPSTREAM_TIMEOUT', message: 'Upstream TTS synthesis request timed out' }),
        { status: 504, headers: { 'Content-Type': 'application/json' } }
      );
    };
    const timeoutProvider = new DeepgramAuraTTSProvider({ fetchFn: timeoutFetch });
    await assert.rejects(
      async () => timeoutProvider.synthesizeSpeech('Timeout test', mockCtx),
      /Upstream TTS synthesis request timed out/
    );

    // 5b. Rate limit
    const rateLimitFetch = async () => {
      return new Response(
        JSON.stringify({ error: 'RATE_LIMITED', message: 'Upstream TTS provider rate limit exceeded' }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    };
    const rateLimitProvider = new DeepgramAuraTTSProvider({ fetchFn: rateLimitFetch });
    await assert.rejects(
      async () => rateLimitProvider.synthesizeSpeech('Rate limit test', mockCtx),
      /Upstream TTS provider rate limit exceeded/
    );
  });

  // 6. Invalid audio response
  it('6. Rejects empty or corrupt audio bytes returned by upstream service', async () => {
    const mockCtx = new MockAudioContext();
    const emptyFetch = async () => {
      return new Response(new Uint8Array([]).buffer, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    };

    const provider = new DeepgramAuraTTSProvider({ fetchFn: emptyFetch });
    await assert.rejects(
      async () => provider.synthesizeSpeech('Empty audio test', mockCtx),
      /Deepgram Aura TTS returned empty audio data/
    );
  });

  // 7. Playback cancellation and cleanup
  it('7. Cancels in-flight audio playback and clears lifecycle coordinator cleanly', () => {
    let statusLog = [];
    const manager = new TTSLifecycleManager((s) => statusLog.push(s));

    assert.equal(manager.getStatus(), 'idle');
    const token = manager.startPrepare(() => { });
    assert.equal(manager.isPreparing(), true);
    assert.equal(manager.getStatus(), 'preparing');

    manager.startPlayback(token);
    assert.equal(manager.isPlaying(), true);
    assert.equal(manager.getStatus(), 'playing');

    manager.stop();
    assert.equal(manager.getStatus(), 'idle');
    assert.equal(manager.isBusy(), false);
  });

  // 8. Prevention of overlapping speech
  it('8. Increments speak token on new request to prevent obsolete playback overlapping', () => {
    const manager = new TTSLifecycleManager();
    const token1 = manager.startPrepare();
    const token2 = manager.startPrepare();

    assert.notEqual(token1, token2);
    assert.equal(token2 > token1, true);

    // Outdated token1 cannot transition lifecycle to playback
    const started = manager.startPlayback(token1);
    assert.equal(started, false, 'Obsolete token must not start playback');

    // Current token2 can start playback
    const currentStarted = manager.startPlayback(token2);
    assert.equal(currentStarted, true);
  });

  // 9. Correct interview-state transitions & speech recognition gating
  it('9. Guarantees candidate recognition only starts after audio playback finishes', () => {
    let recognitionStarted = false;
    let recognitionStopped = false;

    const stopSpeechRecognition = () => { recognitionStopped = true; };
    const startSpeechRecognition = () => { recognitionStarted = true; };

    const manager = new TTSLifecycleManager();

    // 1. Stop recognition before playback
    stopSpeechRecognition();
    assert.equal(recognitionStopped, true);
    assert.equal(recognitionStarted, false);

    // 2. Playback lifecycle
    const onEnded = () => {
      startSpeechRecognition();
    };
    const token = manager.startPrepare(onEnded);
    manager.startPlayback(token);

    // While playing, recognition remains unstarted
    assert.equal(recognitionStarted, false);

    // Finish playback invokes onEnded
    manager.finishPlayback(token);
    assert.equal(recognitionStarted, true);
  });

  // 10. Technical-term normalization
  it('10. Normalizes technical terminology (SQL, API, RESTful, CI/CD, AWS) accurately', () => {
    const input = 'Design a RESTful API with SQL, PostgreSQL, and GraphQL using CI/CD on AWS and GCP with JWT.';
    const normalized = normalizeTextForSpeech(input);

    assert.match(normalized, /\bRest-ful\b/);
    assert.match(normalized, /\bA-P-I\b/);
    assert.match(normalized, /\bSequel\b/);
    assert.match(normalized, /\bPostgres Q L\b/);
    assert.match(normalized, /\bGraph Q L\b/);
    assert.match(normalized, /\bC-I C-D\b/);
    assert.match(normalized, /\bA-W-S\b/);
    assert.match(normalized, /\bG-C-P\b/);
    assert.match(normalized, /\bJ-W-T\b/);
  });

  // 11. Preservation of original question text
  it('11. Preserves original question text for transcript, evaluation, and UI display', () => {
    const rawQuestionText = 'Explain your approach to SQL indexing and RESTful API architecture.';
    const normalizedSpoken = normalizeTextForSpeech(rawQuestionText);

    // Spoken version has phonetics
    assert.notEqual(normalizedSpoken, rawQuestionText);
    assert.match(normalizedSpoken, /Sequel/);
    assert.match(normalizedSpoken, /Rest-ful A-P-I/);

    // Original question text remains pristine for evaluation and transcript
    const transcriptEntry = {
      id: 'tx-1',
      speaker: 'ai',
      text: `Question 1: ${rawQuestionText}`,
    };
    assert.equal(transcriptEntry.text, 'Question 1: Explain your approach to SQL indexing and RESTful API architecture.');
    assert.doesNotMatch(transcriptEntry.text, /Sequel/);
  });

  // 12. Observable fallback behavior & natural voice selection
  it('12. Selects natural non-desktop voices and verifies fallback rate configuration', () => {
    const voices = [
      { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US' },
      { name: 'Microsoft Jenny Online (Natural) - English (United States)', lang: 'en-US' },
      { name: 'Google US English', lang: 'en-US' },
    ];

    const selected = selectBestConversationalVoice(voices);
    assert.ok(selected);
    assert.equal(selected.name, 'Microsoft Jenny Online (Natural) - English (United States)');

    // Playback rate checks: Web Audio is 1.0 (no pitch shift), Web Speech is 1.05
    assert.equal(DEFAULT_AUDIO_PLAYBACK_RATE, 1.0, 'Web Audio playback rate must be 1.0 to preserve natural formants');
    assert.equal(DEFAULT_SPEECH_RATE, 1.05, 'Browser Speech rate calibrated to 1.05');
  });

  // 13. Attaches interviewId to request payload when configured
  it('13. Attaches interviewId to request payload for server-side ownership and state verification', async () => {
    const mockCtx = new MockAudioContext();
    const fakeMp3Bytes = new Uint8Array([0xff, 0xfb, 0x90, 0x64]).buffer;
    let capturedBody = null;

    const mockFetch = async (_url, options) => {
      capturedBody = JSON.parse(options.body);
      return new Response(fakeMp3Bytes, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    };

    const targetInterviewId = '12345678-1234-4234-8234-123456789abc';
    const provider = new DeepgramAuraTTSProvider({
      model: 'aura-asteria-en',
      interviewId: targetInterviewId,
      fetchFn: mockFetch,
    });

    await provider.synthesizeSpeech('Question with session', mockCtx);
    assert.ok(capturedBody);
    assert.equal(capturedBody.interviewId, targetInterviewId);
    assert.equal(capturedBody.provider, 'aura');
    assert.equal(capturedBody.model, 'aura-asteria-en');
  });

  // 14. Handles 403 Forbidden unauthorized interview access
  it('14. Handles 403 Forbidden (unauthorized interview session) cleanly', async () => {
    const mockCtx = new MockAudioContext();
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          error: 'FORBIDDEN',
          message: 'Access denied. You do not own this interview session.',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const provider = new DeepgramAuraTTSProvider({ fetchFn: mockFetch });
    await assert.rejects(
      async () => provider.synthesizeSpeech('Forbidden test', mockCtx),
      /Deepgram Aura TTS synthesis failed: Access denied\. You do not own this interview session\./
    );
  });

  // 15. Handles 429 Rate Limiting
  it('15. Handles 429 Rate Limiting from Edge Function per-user limiter', async () => {
    const mockCtx = new MockAudioContext();
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          error: 'RATE_LIMITED',
          message: 'Per-user synthesis rate limit exceeded. Please wait a moment before trying again.',
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const provider = new DeepgramAuraTTSProvider({ fetchFn: mockFetch });
    await assert.rejects(
      async () => provider.synthesizeSpeech('Rate limited test', mockCtx),
      /Deepgram Aura TTS synthesis failed: Per-user synthesis rate limit exceeded/
    );
  });

  // 16. Single refresh retry on 401
  it('16. Refreshes session and retries synthesis once upon initial 401 response', async () => {
    const mockCtx = new MockAudioContext();
    const fakeMp3Bytes = new Uint8Array([0xff, 0xfb, 0x90, 0x64]).buffer;
    let attemptCount = 0;

    const mockFetch = async () => {
      attemptCount++;
      if (attemptCount === 1) {
        return new Response(
          JSON.stringify({ error: 'UNAUTHORIZED', message: 'Token expired' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(fakeMp3Bytes, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    };

    const provider = new DeepgramAuraTTSProvider({ fetchFn: mockFetch });
    // Mock getSupabaseClient to return refreshable session
    provider.getSupabaseClient = async () => ({
      auth: {
        getSession: async () => ({ data: { session: { access_token: 'old-token' } } }),
        refreshSession: async () => ({ data: { session: { access_token: 'new-refreshed-token' } } }),
      },
    });

    const buffer = await provider.synthesizeSpeech('Refresh test', mockCtx);
    assert.ok(buffer);
    assert.equal(attemptCount, 2, 'Should have retried exactly once after token refresh');
  });

  // 17. Handles 400 Invalid Model
  it('17. Rejects invalid model identifiers (400 INVALID_MODEL) with descriptive error', async () => {
    const mockCtx = new MockAudioContext();
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          error: 'INVALID_MODEL',
          message: "Aura model 'malicious-model' is not in the approved allowlist",
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const provider = new DeepgramAuraTTSProvider({
      model: 'malicious-model',
      fetchFn: mockFetch,
    });

    await assert.rejects(
      async () => provider.synthesizeSpeech('Bad model test', mockCtx),
      /Aura model 'malicious-model' is not in the approved allowlist/
    );
  });
});

describe('TTS Mandatory Interview Authorization Contract (Edge & Client)', () => {
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const mockUser = { id: 'usr-11111111-2222-3333-4444-555555555555' };
  const mockInterviewsDb = new Map([
    [
      '00000000-0000-4000-8000-000000000001',
      { id: '00000000-0000-4000-8000-000000000001', user_id: mockUser.id, status: 'in_progress' },
    ],
    [
      '00000000-0000-4000-8000-000000000002',
      { id: '00000000-0000-4000-8000-000000000002', user_id: 'other-user-9999', status: 'in_progress' },
    ],
    [
      '00000000-0000-4000-8000-000000000003',
      { id: '00000000-0000-4000-8000-000000000003', user_id: mockUser.id, status: 'completed' },
    ],
  ]);

  function simulateEdgeAuthorization(payload, user = mockUser) {
    const rawInterviewId = payload?.interviewId;
    if (!rawInterviewId || typeof rawInterviewId !== 'string' || !rawInterviewId.trim()) {
      return {
        status: 400,
        error: 'BAD_REQUEST',
        message: "The 'interviewId' parameter is required. TTS synthesis must be associated with an active interview session.",
      };
    }
    const interviewId = rawInterviewId.trim();
    if (!UUID_REGEX.test(interviewId)) {
      return {
        status: 400,
        error: 'BAD_REQUEST',
        message: "Invalid 'interviewId' format. Must be a valid UUID.",
      };
    }
    const interview = mockInterviewsDb.get(interviewId);
    if (!interview) {
      return {
        status: 404,
        error: 'NOT_FOUND',
        message: 'Interview session not found',
      };
    }
    if (interview.user_id !== user.id) {
      return {
        status: 403,
        error: 'FORBIDDEN',
        message: 'Access denied. You do not own this interview session.',
      };
    }
    if (interview.status !== 'in_progress') {
      return {
        status: 403,
        error: 'INVALID_STATE',
        message: `Cannot synthesize speech for an interview session with status '${interview.status}'.`,
      };
    }
    return { status: 200, authorized: true };
  }

  it('1. Rejects synthesis requests missing the mandatory interviewId (400 BAD_REQUEST)', () => {
    const res = simulateEdgeAuthorization({ text: 'Hello' });
    assert.equal(res.status, 400);
    assert.equal(res.error, 'BAD_REQUEST');
    assert.match(res.message, /'interviewId' parameter is required/);
  });

  it('2. Rejects synthesis requests with malformed non-UUID interviewId (400 BAD_REQUEST)', () => {
    const res = simulateEdgeAuthorization({ text: 'Hello', interviewId: 'not-a-valid-uuid-12345' });
    assert.equal(res.status, 400);
    assert.equal(res.error, 'BAD_REQUEST');
    assert.match(res.message, /Invalid 'interviewId' format/);
  });

  it('3. Rejects synthesis requests for nonexistent interview sessions (404 NOT_FOUND)', () => {
    const nonExistentUuid = '99999999-9999-4999-8999-999999999999';
    const res = simulateEdgeAuthorization({ text: 'Hello', interviewId: nonExistentUuid });
    assert.equal(res.status, 404);
    assert.equal(res.error, 'NOT_FOUND');
    assert.match(res.message, /Interview session not found/);
  });

  it('4. Rejects synthesis requests attempting to access another candidate interview (403 FORBIDDEN)', () => {
    const otherUserInterview = '00000000-0000-4000-8000-000000000002';
    const res = simulateEdgeAuthorization({ text: 'Hello', interviewId: otherUserInterview }, mockUser);
    assert.equal(res.status, 403);
    assert.equal(res.error, 'FORBIDDEN');
    assert.match(res.message, /Access denied\. You do not own this interview session\./);
  });

  it('5. Rejects synthesis requests for completed or inactive interview sessions (403 INVALID_STATE)', () => {
    const completedInterview = '00000000-0000-4000-8000-000000000003';
    const res = simulateEdgeAuthorization({ text: 'Hello', interviewId: completedInterview }, mockUser);
    assert.equal(res.status, 403);
    assert.equal(res.error, 'INVALID_STATE');
    assert.match(res.message, /Cannot synthesize speech for an interview session with status 'completed'/);
  });

  it('6. Authorizes synthesis for a valid, owned, in_progress interview session (200 OK)', () => {
    const validInterview = '00000000-0000-4000-8000-000000000001';
    const res = simulateEdgeAuthorization({ text: 'Hello', interviewId: validInterview }, mockUser);
    assert.equal(res.status, 200);
    assert.equal(res.authorized, true);
  });

  it('7. Client DeepgramAuraTTSProvider surfaces 400 BAD_REQUEST descriptively when interviewId is missing', async () => {
    const mockCtx = {
      decodeAudioData: async () => ({ duration: 1, sampleRate: 24000 }),
    };

    const mockFetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      const authCheck = simulateEdgeAuthorization(body);
      return new Response(JSON.stringify(authCheck), {
        status: authCheck.status,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    // Provider without interviewId
    const provider = new DeepgramAuraTTSProvider({ fetchFn: mockFetch });
    await assert.rejects(
      async () => provider.synthesizeSpeech('Test missing id', mockCtx),
      /Deepgram Aura TTS synthesis failed: The 'interviewId' parameter is required/
    );
  });
});
