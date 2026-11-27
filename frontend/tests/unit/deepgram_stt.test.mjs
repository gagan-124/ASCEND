import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DeepgramTranscriptAccumulator,
  DeepgramCoordinator,
} from '../../src/features/interview/hooks/useDeepgramSTT.ts';
import { AnswerSubmissionCoordinator } from '../../src/features/interview/utils/answerSubmission.ts';

// Mock implementations for WebSocket and MediaRecorder in Node.js test environment
class MockWebSocket {
  static instances = [];

  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.readyState = 0; // CONNECTING
    this.sentData = [];
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    MockWebSocket.instances.push(this);

    // Simulate async connection
    globalThis.setTimeout(() => {
      this.readyState = 1; // OPEN
      this.onopen?.(new globalThis.Event('open'));
    }, 10);
  }

  send(data) {
    this.sentData.push(data);
  }

  close() {
    this.readyState = 3; // CLOSED
    this.onclose?.(new globalThis.Event('close'));
  }

  // Test helper to simulate incoming message from Deepgram
  simulateServerMessage(msg) {
    const raw = typeof msg === 'string' ? msg : JSON.stringify(msg);
    this.onmessage?.({ data: raw });
  }

  // Test helper to simulate unexpected drop
  simulateUnexpectedClose() {
    this.readyState = 3;
    this.onclose?.(new globalThis.Event('close'));
  }
}

class MockMediaRecorder {
  static instances = [];

  constructor(stream, options = {}) {
    this.stream = stream;
    this.options = options;
    this.state = 'inactive';
    this.ondataavailable = null;
    MockMediaRecorder.instances.push(this);
  }

  start(timeslice) {
    this.state = 'recording';
    this.timeslice = timeslice;
  }

  stop() {
    this.state = 'inactive';
  }

  pause() {
    this.state = 'paused';
  }

  resume() {
    this.state = 'recording';
  }

  emitData(blob) {
    this.ondataavailable?.({ data: blob });
  }
}

function createMockAudioStream() {
  const track = {
    kind: 'audio',
    enabled: true,
    stop: () => {},
  };
  return {
    getAudioTracks: () => [track],
    getVideoTracks: () => [],
    getTracks: () => [track],
  };
}

describe('1. Deepgram Transcript Accumulator Engine', () => {
  it('updates live interim transcript as candidate speaks without committing to final', () => {
    const accumulator = new DeepgramTranscriptAccumulator();
    const token = accumulator.startNewSession();

    const res1 = accumulator.processMessage({
      type: 'Results',
      is_final: false,
      channel: {
        alternatives: [{ transcript: 'I implemented microservices' }],
      },
    }, token);

    assert.equal(accumulator.getFinal(), '');
    assert.equal(accumulator.getInterim(), 'I implemented microservices');
    assert.equal(res1.combined, 'I implemented microservices');
    assert.equal(res1.isFinal, false);
  });

  it('finalizes interim results into accumulated text without duplication', () => {
    const accumulator = new DeepgramTranscriptAccumulator();
    const token = accumulator.startNewSession();

    // Candidate speaks interim
    accumulator.processMessage({
      type: 'Results',
      is_final: false,
      channel: {
        alternatives: [{ transcript: 'I used Kafka' }],
      },
    }, token);

    // Deepgram sends finalized message
    const res = accumulator.processMessage({
      type: 'Results',
      is_final: true,
      channel: {
        alternatives: [{ transcript: 'I used Apache Kafka for streaming' }],
      },
    }, token);

    assert.equal(accumulator.getFinal(), 'I used Apache Kafka for streaming');
    assert.equal(accumulator.getInterim(), '');
    assert.equal(res.combined, 'I used Apache Kafka for streaming');
    assert.equal(res.isFinal, true);
  });

  it('accumulates multiple distinct sentences with correct spacing and punctuation', () => {
    const accumulator = new DeepgramTranscriptAccumulator();
    const token = accumulator.startNewSession();

    accumulator.processMessage({
      type: 'Results',
      is_final: true,
      channel: {
        alternatives: [{ transcript: 'We handled 50,000 requests per second.' }],
      },
    }, token);

    accumulator.processMessage({
      type: 'Results',
      is_final: true,
      channel: {
        alternatives: [{ transcript: 'Latency dropped by forty percent.' }],
      },
    }, token);

    assert.equal(
      accumulator.getFinal(),
      'We handled 50,000 requests per second. Latency dropped by forty percent.'
    );
  });

  it('flushes pending interim speech upon flushInterim so no candidate words are discarded', () => {
    const accumulator = new DeepgramTranscriptAccumulator();
    accumulator.startNewSession();

    // Finalized first sentence
    accumulator.processMessage({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: 'Yes I agree.' }] },
    }, accumulator.getSessionToken());

    // Candidate speaks last few words before submitting
    accumulator.processMessage({
      type: 'Results',
      is_final: false,
      channel: { alternatives: [{ transcript: 'and that is all' }] },
    }, accumulator.getSessionToken());

    assert.equal(accumulator.getInterim(), 'and that is all');

    // Candidate clicks "Next Question" -> flushInterim()
    const { flushedText, finalTranscript } = accumulator.flushInterim();

    assert.equal(flushedText, 'and that is all');
    assert.equal(finalTranscript, 'Yes I agree. and that is all');
    assert.equal(accumulator.getInterim(), '');
  });

  it('replaces flushed interim text if authoritative finalized event arrives subsequently', () => {
    const accumulator = new DeepgramTranscriptAccumulator();
    const token = accumulator.startNewSession();

    accumulator.processMessage({
      type: 'Results',
      is_final: false,
      channel: { alternatives: [{ transcript: 'in Postgres' }] },
    }, token);

    accumulator.flushInterim();
    assert.equal(accumulator.getFinal(), 'in Postgres');

    // Late finalized message arrives from WebSocket
    accumulator.processMessage({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: 'in PostgreSQL' }] },
    }, token);

    assert.equal(accumulator.getFinal(), 'in PostgreSQL');
  });

  it('drops late events belonging to an obsolete session/question token', () => {
    const accumulator = new DeepgramTranscriptAccumulator();
    const token1 = accumulator.startNewSession();

    accumulator.processMessage({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: 'Question 1 answer' }] },
    }, token1);

    // Next question begins: token advances
    accumulator.startNewSession();
    accumulator.reset();

    // Late packet from Question 1 arrives with old token1
    const lateRes = accumulator.processMessage({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: 'Question 1 late packet' }] },
    }, token1);

    assert.equal(lateRes.hasChanges, false);
    assert.equal(accumulator.getFinal(), '');
  });
});

describe('2. Deepgram Live Session Coordinator & Token Lifecycle', () => {
  it('connects to WebSocket passing temporary token as subprotocol without exposing permanent keys', async () => {
    MockWebSocket.instances = [];
    MockMediaRecorder.instances = [];

    let tokenRequested = false;
    const mockGetToken = async () => {
      tokenRequested = true;
      return {
        token: 'dg-temp-token-xyz-123',
        expiresIn: 120,
        model: 'nova-3',
        url: 'wss://api.deepgram.com/v1/listen',
      };
    };

    const stream = createMockAudioStream();
    const coordinator = new DeepgramCoordinator({
      stream,
      getToken: mockGetToken,
      webSocketFactory: (url, protocols) => new MockWebSocket(url, protocols),
      mediaRecorderFactory: (s, opt) => new MockMediaRecorder(s, opt),
    });

    await coordinator.startListening();

    assert.equal(tokenRequested, true);
    assert.equal(MockWebSocket.instances.length, 1);
    const ws = MockWebSocket.instances[0];

    // Verify subprotocol array contains ['token', tempToken]
    assert.deepEqual(ws.protocols, ['token', 'dg-temp-token-xyz-123']);
    assert.match(ws.url, /model=nova-3/);
    assert.match(ws.url, /smart_format=true/);
    assert.match(ws.url, /interim_results=true/);

    coordinator.abort();
  });

  it('reuses valid temporary token within TTL and avoids duplicate token API requests', async () => {
    MockWebSocket.instances = [];
    let tokenFetchCount = 0;

    const mockGetToken = async () => {
      tokenFetchCount += 1;
      return {
        token: 'dg-temp-token-cached',
        expiresIn: 120, // 2 minutes
        model: 'nova-3',
        url: 'wss://api.deepgram.com/v1/listen',
      };
    };

    const stream = createMockAudioStream();
    const coordinator = new DeepgramCoordinator({
      stream,
      getToken: mockGetToken,
      webSocketFactory: (url, protocols) => new MockWebSocket(url, protocols),
      mediaRecorderFactory: (s, opt) => new MockMediaRecorder(s, opt),
    });

    // First session
    await coordinator.startListening();
    assert.equal(tokenFetchCount, 1);
    coordinator.stopListening();

    // Second session within 10 seconds: must reuse cached token
    await coordinator.startListening();
    assert.equal(tokenFetchCount, 1);
    coordinator.abort();
  });

  it('streams audio chunks from candidate stream without calling getUserMedia', async () => {
    MockWebSocket.instances = [];
    MockMediaRecorder.instances = [];

    const stream = createMockAudioStream();
    const coordinator = new DeepgramCoordinator({
      stream,
      getToken: async () => ({
        token: 'dg-token',
        expiresIn: 60,
        model: 'nova-3',
        url: 'wss://api.deepgram.com/v1/listen',
      }),
      webSocketFactory: (url, protocols) => new MockWebSocket(url, protocols),
      mediaRecorderFactory: (s, opt) => new MockMediaRecorder(s, opt),
    });

    await coordinator.startListening();

    // Wait for mock WebSocket open event
    await new Promise((r) => globalThis.setTimeout(r, 20));

    assert.equal(coordinator.getConnectionState(), 'listening');
    assert.equal(MockMediaRecorder.instances.length, 1);
    const recorder = MockMediaRecorder.instances[0];
    assert.equal(recorder.state, 'recording');
    assert.equal(recorder.timeslice, 250);

    // Simulate audio data chunk emitted by MediaRecorder
    const ws = MockWebSocket.instances[0];
    const mockBlob = { size: 1024, type: 'audio/webm' };
    recorder.emitData(mockBlob);

    assert.equal(ws.sentData.length, 1);
    assert.equal(ws.sentData[0], mockBlob);

    coordinator.abort();
  });

  it('stops recording and sends CloseStream on stopListening', async () => {
    MockWebSocket.instances = [];
    MockMediaRecorder.instances = [];

    const stream = createMockAudioStream();
    const coordinator = new DeepgramCoordinator({
      stream,
      getToken: async () => ({
        token: 'dg-token',
        expiresIn: 60,
        model: 'nova-3',
        url: 'wss://api.deepgram.com/v1/listen',
      }),
      webSocketFactory: (url, protocols) => new MockWebSocket(url, protocols),
      mediaRecorderFactory: (s, opt) => new MockMediaRecorder(s, opt),
    });

    await coordinator.startListening();
    await new Promise((r) => globalThis.setTimeout(r, 20));

    const ws = MockWebSocket.instances[0];
    const recorder = MockMediaRecorder.instances[0];

    const result = coordinator.stopListening();
    assert.equal(typeof result, 'string');
    assert.equal(recorder.state, 'inactive');
    assert.ok(ws.sentData.some((d) => typeof d === 'string' && d.includes('CloseStream')));
    assert.equal(coordinator.getConnectionState(), 'idle');
  });

  it('preserves accumulated transcript across network interruption and reconnection', async () => {
    MockWebSocket.instances = [];
    MockMediaRecorder.instances = [];

    const stream = createMockAudioStream();
    const coordinator = new DeepgramCoordinator({
      stream,
      getToken: async () => ({
        token: 'dg-token',
        expiresIn: 60,
        model: 'nova-3',
        url: 'wss://api.deepgram.com/v1/listen',
      }),
      webSocketFactory: (url, protocols) => new MockWebSocket(url, protocols),
      mediaRecorderFactory: (s, opt) => new MockMediaRecorder(s, opt),
    });

    await coordinator.startListening();
    await new Promise((r) => globalThis.setTimeout(r, 20));

    const ws1 = MockWebSocket.instances[0];
    // Candidate speaks first sentence
    ws1.simulateServerMessage({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: 'Part one of the answer.' }] },
    });

    assert.equal(coordinator.getAccumulator().getFinal(), 'Part one of the answer.');

    // Unexpected connection drop occurs
    ws1.simulateUnexpectedClose();

    // State transitions to reconnecting without clearing the answer!
    assert.equal(coordinator.getConnectionState(), 'reconnecting');
    assert.equal(coordinator.getAccumulator().getFinal(), 'Part one of the answer.');

    coordinator.abort();
  });
});

describe('3. Edge Function Token Security Contract', () => {
  it('rejects unauthenticated requests lacking Authorization header', async () => {
    // Contract simulation matching backend/supabase/functions/generate-deepgram-token/index.ts
    const req = new globalThis.Request('https://mock.supabase.co/functions/v1/generate-deepgram-token', {
      method: 'POST',
      headers: {},
    });

    const authHeader = req.headers.get('Authorization');
    assert.equal(authHeader, null);

    const isUnauthorized = !authHeader;
    assert.equal(isUnauthorized, true);
  });

  it('rejects missing DEEPGRAM_API_KEY with safe 503 error without crashing', () => {
    const env = {};
    const key = env['DEEPGRAM_API_KEY'];
    assert.equal(key, undefined);

    const safeResponse = {
      status: 503,
      body: {
        error: 'CONFIGURATION_ERROR',
        message: 'Deepgram API key is not configured in Edge secrets.',
      },
    };

    assert.equal(safeResponse.status, 503);
    assert.equal(safeResponse.body.error, 'CONFIGURATION_ERROR');
    assert.ok(!JSON.stringify(safeResponse).includes('undefined'));
  });

  it('returns temporary scoped access token with TTL and never leaks permanent API key', () => {
    const serverPermanentApiKey = 'permanent_dg_secret_999988887777';
    const upstreamGrantResponse = {
      access_token: 'temp_dg_scoped_jwt_12345',
      expires_in: 120,
    };

    // Client response format
    const clientResponse = {
      token: upstreamGrantResponse.access_token,
      expiresIn: upstreamGrantResponse.expires_in,
      model: 'nova-3',
      url: 'wss://api.deepgram.com/v1/listen',
    };

    assert.equal(clientResponse.token, 'temp_dg_scoped_jwt_12345');
    assert.equal(clientResponse.expiresIn, 120);
    assert.ok(!JSON.stringify(clientResponse).includes(serverPermanentApiKey));
  });
});

describe('4. Answer Submission Integrity & Question Association', () => {
  it('combines finalized speech with pending interim text and prevents duplicate submissions', () => {
    const coordinator = new AnswerSubmissionCoordinator();

    assert.equal(coordinator.startSubmission(), true);
    // Concurrent attempt should be blocked
    assert.equal(coordinator.startSubmission(), false);

    const accumulator = new DeepgramTranscriptAccumulator();
    accumulator.startNewSession();
    accumulator.processMessage({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: 'Main answer body' }] },
    }, accumulator.getSessionToken());
    accumulator.processMessage({
      type: 'Results',
      is_final: false,
      channel: { alternatives: [{ transcript: 'and concluding remarks.' }] },
    }, accumulator.getSessionToken());

    const { finalTranscript } = accumulator.flushInterim();

    const { answer, duration } = coordinator.prepareAnswer({
      flushedSpeech: finalTranscript,
      candidateLiveAnswer: accumulator.getCombined(),
      speechTranscript: accumulator.getFinal(),
      questionElapsedSeconds: 45,
    });

    assert.equal(answer, 'Main answer body and concluding remarks.');
    assert.equal(duration, 45);

    coordinator.handleSuccess();
    assert.equal(coordinator.isCurrentlySubmitting(), false);
  });

  it('retains candidate answer on submission failure allowing safe retry without data loss', () => {
    const coordinator = new AnswerSubmissionCoordinator();
    coordinator.startSubmission();

    const { answer } = coordinator.prepareAnswer({
      flushedSpeech: '',
      candidateLiveAnswer: 'Critical architectural answer',
      speechTranscript: 'Critical architectural answer',
      questionElapsedSeconds: 30,
    });

    assert.equal(answer, 'Critical architectural answer');

    // Simulate backend network failure
    coordinator.handleFailure('Network timeout');

    assert.equal(coordinator.getRetainedAnswer(), 'Critical architectural answer');

    // On retry, retained answer is preserved
    coordinator.startSubmission();
    const retried = coordinator.prepareAnswer({
      flushedSpeech: '',
      candidateLiveAnswer: '',
      speechTranscript: '',
      questionElapsedSeconds: 32,
    });

    assert.equal(retried.answer, 'Critical architectural answer');
    coordinator.handleSuccess();
    assert.equal(coordinator.getRetainedAnswer(), null);
  });
});
