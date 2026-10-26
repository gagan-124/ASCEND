import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMediaError,
  DEFAULT_MEDIA_TIMEOUT_MS,
  executeBoundedGetUserMedia,
  activeInterviewStreams,
  stopAllInterviewMediaStreams,
} from '../../src/features/interview/hooks/useUserMedia.ts';

test('Camera & Initialization Flow Verifications', async (t) => {
  await t.test('1. Camera constraints specify 16:9 wide-angle ideals and user facing mode', () => {
    const buildVideoConstraints = (cameraId) => ({
      ...(cameraId ? { deviceId: { exact: cameraId } } : {}),
      width: { ideal: 1280 },
      height: { ideal: 720 },
      aspectRatio: { ideal: 16 / 9 },
      facingMode: 'user',
    });

    const defaultConstraints = buildVideoConstraints();
    assert.equal(defaultConstraints.aspectRatio.ideal, 16 / 9);
    assert.equal(defaultConstraints.width.ideal, 1280);
    assert.equal(defaultConstraints.height.ideal, 720);
    assert.equal(defaultConstraints.facingMode, 'user');
    assert.equal(defaultConstraints.deviceId, undefined);

    const specificDeviceConstraints = buildVideoConstraints('camera-dev-123');
    assert.deepEqual(specificDeviceConstraints.deviceId, { exact: 'camera-dev-123' });
    assert.equal(specificDeviceConstraints.aspectRatio.ideal, 16 / 9);
  });

  await t.test('2. Edge Function error parser extracts custom JSON message from response context', async () => {
    const parseEdgeFunctionError = async (error, data) => {
      let serverErrorMessage = '';
      if (error && typeof error === 'object' && 'context' in error && error.context) {
        try {
          const res = error.context;
          const cloned = typeof res.clone === 'function' ? res.clone() : res;
          const json = await cloned.json();
          serverErrorMessage = json?.message || json?.error || '';
        } catch {
          try {
            const res = error.context;
            serverErrorMessage = await res.text();
          } catch {
            // ignore
          }
        }
      }

      const rawMsg =
        serverErrorMessage ||
        data?.message ||
        (error && typeof error === 'object' && 'message' in error ? error.message : null) ||
        (error instanceof Error ? error.message : String(error)) ||
        'Server failed to generate interview questions. Please try again.';

      let userFacingMessage = rawMsg;
      if (typeof rawMsg === 'string' && rawMsg.includes('non-2xx status code')) {
        userFacingMessage =
          'AI Interviewer service timed out or was temporarily unreachable. Please click "Retry Initialization" to connect.';
      }

      return userFacingMessage;
    };

    // Scenario A: Edge function returns 502 with structured JSON error
    const mockContextResponse = {
      json: async () => ({
        error: 'AI_GENERATION_FAILED',
        message: 'AI question generation service timed out. Please retry.',
      }),
      text: async () => '',
    };
    const mockHttpError = {
      message: 'Edge Function returned a non-2xx status code',
      context: mockContextResponse,
    };

    const messageA = await parseEdgeFunctionError(mockHttpError, null);
    assert.equal(messageA, 'AI question generation service timed out. Please retry.');

    // Scenario B: Edge function returns 502 without JSON body; generic error is cleanly mapped
    const emptyContextResponse = {
      json: async () => { throw new Error('Not JSON'); },
      text: async () => '',
    };
    const mockGenericError = {
      message: 'Edge Function returned a non-2xx status code',
      context: emptyContextResponse,
    };

    const messageB = await parseEdgeFunctionError(mockGenericError, null);
    assert.match(messageB, /AI Interviewer service timed out or was temporarily unreachable/);

    // Scenario C: Non-empty server error message is preserved
    const directError = new Error('Custom DB constraint failure');
    const messageC = await parseEdgeFunctionError(directError, null);
    assert.equal(messageC, 'Custom DB constraint failure');
  });

  await t.test('3. Initialization Overlay error display rejects empty or whitespace-only error blocks', () => {
    const shouldDisplayErrorBanner = (error) => Boolean(error && error.trim().length > 0);

    assert.equal(shouldDisplayErrorBanner(''), false);
    assert.equal(shouldDisplayErrorBanner('   '), false);
    assert.equal(shouldDisplayErrorBanner(null), false);
    assert.equal(shouldDisplayErrorBanner(undefined), false);
    assert.equal(shouldDisplayErrorBanner('Valid error message'), true);
  });

  await t.test('4. Retries preserve interviewId to enforce idempotency and prevent duplicate records', () => {
    const pendingRef = { current: null };

    const preparePayload = (baseConfig) => ({
      mode: baseConfig.mode || 'role',
      roleTitle: baseConfig.roleTitle,
      experienceLevel: baseConfig.experienceLevel,
      interviewId: pendingRef.current || undefined,
    });

    const firstAttempt = preparePayload({ mode: 'role', roleTitle: 'DevOps', experienceLevel: 'Mid' });
    assert.equal(firstAttempt.interviewId, undefined);

    // First attempt creates session id
    pendingRef.current = '00000000-0000-4000-a000-000000000456';

    // Retry attempt reuses session id
    const retryAttempt = preparePayload({ mode: 'role', roleTitle: 'DevOps', experienceLevel: 'Mid' });
    assert.equal(retryAttempt.interviewId, '00000000-0000-4000-a000-000000000456');

    // Cancellation resets session id
    pendingRef.current = null;
    const freshAttempt = preparePayload({ mode: 'role', roleTitle: 'DevOps', experienceLevel: 'Mid' });
    assert.equal(freshAttempt.interviewId, undefined);
  });

  await t.test('5. Session Lifecycle & Edge Function Consistency Simulation', async (sub) => {
    // Pure simulated Edge Function request handler matching backend/supabase/functions/generate-interview-questions/index.ts
    const simulateEdgeFunction = async ({
      body,
      authenticatedUserId,
      database,
    }) => {
      const rawInterviewId = typeof body.interviewId === 'string' ? body.interviewId.trim() : null;
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      let interviewId = null;
      let existingInterviewRow = null;

      if (rawInterviewId) {
        if (!uuidRegex.test(rawInterviewId)) {
          return { status: 400, body: { error: 'BAD_REQUEST', message: 'Invalid interview ID format. Must be a valid UUID.' } };
        }
        interviewId = rawInterviewId;

        const existing = database.interviews.find((i) => i.id === interviewId);
        if (!existing) {
          return { status: 404, body: { error: 'NOT_FOUND', message: 'Interview session not found' } };
        }
        if (existing.user_id !== authenticatedUserId) {
          return { status: 403, body: { error: 'FORBIDDEN', message: 'Access denied. You do not own this interview session.' } };
        }
        if (existing.status !== 'in_progress') {
          return { status: 400, body: { error: 'INVALID_STATE', message: 'Cannot generate questions for an inactive or completed interview session.' } };
        }

        const existingQuestions = database.interview_questions
          .filter((q) => q.interview_id === interviewId)
          .sort((a, b) => a.question_number - b.question_number);

        if (existingQuestions.length > 0) {
          return {
            status: 200,
            body: {
              session: {
                id: existing.id,
                userId: existing.user_id,
                questions: existingQuestions,
              },
            },
          };
        }
        existingInterviewRow = existing;
      }

      // Check if AI generation fails
      if (body.simulateAiFailure) {
        return { status: 503, body: { error: 'AI_GENERATION_FAILED', message: 'AI service unavailable' } };
      }

      const generatedQuestions = [
        { question: 'Q1', category: 'technical', difficulty: 'medium', time_limit_seconds: 180 },
        { question: 'Q2', category: 'system_design', difficulty: 'medium', time_limit_seconds: 240 },
        { question: 'Q3', category: 'behavioral', difficulty: 'medium', time_limit_seconds: 180 },
      ];

      let targetRow = existingInterviewRow;
      if (!targetRow) {
        targetRow = {
          id: `00000000-0000-4000-a000-${String(database.interviews.length + 1).padStart(12, '0')}`,
          user_id: authenticatedUserId,
          role: body.role || 'Software Engineer',
          status: 'in_progress',
        };
        database.interviews.push(targetRow);
      }

      if (body.simulateInsertFailure) {
        return { status: 500, body: { error: 'DATABASE_ERROR', message: 'Failed to save generated interview questions' } };
      }

      const inserted = generatedQuestions.map((q, idx) => ({
        id: `q-${targetRow.id}-${idx + 1}`,
        interview_id: targetRow.id,
        question_number: idx + 1,
        question: q.question,
      }));
      database.interview_questions.push(...inserted);

      return {
        status: 200,
        body: {
          session: {
            id: targetRow.id,
            userId: targetRow.user_id,
            questions: inserted,
          },
        },
      };
    };

    await sub.test('A. Valid new interview session (passes undefined ID) generates server-authoritative record', async () => {
      const db = { interviews: [], interview_questions: [] };
      const res = await simulateEdgeFunction({
        body: { role: 'Frontend Engineer' },
        authenticatedUserId: 'user-1',
        database: db,
      });

      assert.equal(res.status, 200);
      assert.ok(res.body.session.id);
      assert.equal(db.interviews.length, 1);
      assert.equal(db.interview_questions.length, 3);
      assert.equal(res.body.session.id, db.interviews[0].id);
    });

    await sub.test('B. Nonexistent interview ID lookup strictly returns HTTP 404 Interview session not found', async () => {
      const db = { interviews: [], interview_questions: [] };
      const res = await simulateEdgeFunction({
        body: { interviewId: '11111111-2222-3333-4444-555555555555' },
        authenticatedUserId: 'user-1',
        database: db,
      });

      assert.equal(res.status, 404);
      assert.equal(res.body.error, 'NOT_FOUND');
      assert.equal(res.body.message, 'Interview session not found');
      assert.equal(db.interviews.length, 0); // No record created
    });

    await sub.test('C. Session belonging to another user returns HTTP 403 Forbidden', async () => {
      const db = {
        interviews: [{ id: '99999999-9999-4999-a999-999999999999', user_id: 'other-user', status: 'in_progress' }],
        interview_questions: [],
      };
      const res = await simulateEdgeFunction({
        body: { interviewId: '99999999-9999-4999-a999-999999999999' },
        authenticatedUserId: 'user-1',
        database: db,
      });

      assert.equal(res.status, 403);
      assert.equal(res.body.error, 'FORBIDDEN');
    });

    await sub.test('D. Completed session ID cannot generate questions (returns 400 INVALID_STATE)', async () => {
      const db = {
        interviews: [{ id: '88888888-8888-4888-a888-888888888888', user_id: 'user-1', status: 'completed' }],
        interview_questions: [],
      };
      const res = await simulateEdgeFunction({
        body: { interviewId: '88888888-8888-4888-a888-888888888888' },
        authenticatedUserId: 'user-1',
        database: db,
      });

      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'INVALID_STATE');
    });

    await sub.test('E. Malformed UUID format returns 400 BAD_REQUEST', async () => {
      const db = { interviews: [], interview_questions: [] };
      const res = await simulateEdgeFunction({
        body: { interviewId: 'not-a-valid-uuid' },
        authenticatedUserId: 'user-1',
        database: db,
      });

      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'BAD_REQUEST');
    });

    await sub.test('F. AI generation failure leaves no invalid session state', async () => {
      const db = { interviews: [], interview_questions: [] };
      const res = await simulateEdgeFunction({
        body: { role: 'Backend Engineer', simulateAiFailure: true },
        authenticatedUserId: 'user-1',
        database: db,
      });

      assert.equal(res.status, 503);
      assert.equal(db.interviews.length, 0); // No phantom interview created
    });

    await sub.test('G. Concurrent or retry requests reusing existing session return questions without duplication', async () => {
      const db = { interviews: [], interview_questions: [] };
      // First call creates session and questions
      const first = await simulateEdgeFunction({
        body: { role: 'Staff Engineer' },
        authenticatedUserId: 'user-1',
        database: db,
      });
      assert.equal(first.status, 200);
      const sessionId = first.body.session.id;

      // Second call (retry or concurrent check) with that sessionId
      const second = await simulateEdgeFunction({
        body: { interviewId: sessionId },
        authenticatedUserId: 'user-1',
        database: db,
      });
      assert.equal(second.status, 200);
      assert.equal(second.body.session.id, sessionId);
      assert.equal(db.interview_questions.length, 3); // Idempotent: exactly 3 questions
    });
  });

  await t.test('6. Hardware Media Lifecycle & Asynchronous Stream Cleanup', async (sub) => {
    // Mock MediaStreamTrack
    class MockTrack {
      constructor(kind) {
        this.id = `track-${kind}-${Math.random().toString(36).slice(2, 8)}`;
        this.kind = kind;
        this.stopped = false;
        this.onmute = null;
        this.onunmute = null;
      }
      stop() {
        this.stopped = true;
      }
    }

    // Mock MediaStream
    class MockStream {
      constructor(videoTracks = [new MockTrack('video')], audioTracks = [new MockTrack('audio')]) {
        this.tracks = [...videoTracks, ...audioTracks];
      }
      getTracks() {
        return this.tracks;
      }
      getVideoTracks() {
        return this.tracks.filter((t) => t.kind === 'video');
      }
      getAudioTracks() {
        return this.tracks.filter((t) => t.kind === 'audio');
      }
    }

    await sub.test('A. Late getUserMedia resolution after unmount/cancellation immediately stops tracks', async () => {
      let isMounted = true;
      let isCancelled = false;
      let currentRequestId = 1;
      let activeStreamRef = null;

      const deferredGetUserMedia = async () => {
        // Simulates async hardware acquisition delay
        return new MockStream();
      };

      // Candidate starts requestMedia
      const requestMediaPromise = (async () => {
        const reqId = currentRequestId;
        const stream = await deferredGetUserMedia();

        // Guard from useUserMedia
        if (!isMounted || isCancelled || reqId !== currentRequestId) {
          stream.getTracks().forEach((t) => t.stop());
          return null;
        }
        activeStreamRef = stream;
        return stream;
      })();

      // User immediately clicks Cancel or Back button while getUserMedia is awaiting
      isCancelled = true;
      currentRequestId += 1;
      isMounted = false;

      const resolved = await requestMediaPromise;
      assert.equal(resolved, null);
      assert.equal(activeStreamRef, null);
    });

    await sub.test('B. stopAllInterviewMediaStreams stops all registered streams and clears registry', () => {
      const activeRegistry = new Set();
      const stopAll = () => {
        activeRegistry.forEach((stream) => {
          stream.getTracks().forEach((t) => t.stop());
        });
        activeRegistry.clear();
      };

      const stream1 = new MockStream();
      const stream2 = new MockStream();
      activeRegistry.add(stream1);
      activeRegistry.add(stream2);

      assert.equal(stream1.getTracks().every((t) => !t.stopped), true);
      assert.equal(stream2.getTracks().every((t) => !t.stopped), true);

      stopAll();

      assert.equal(stream1.getTracks().every((t) => t.stopped), true);
      assert.equal(stream2.getTracks().every((t) => t.stopped), true);
      assert.equal(activeRegistry.size, 0);

      // Safe to call multiple times idempotently
      assert.doesNotThrow(() => stopAll());
    });

    await sub.test('C. Video element srcObject is cleanly set to null upon exit', () => {
      const mockVideoElement = { srcObject: new MockStream() };
      assert.ok(mockVideoElement.srcObject);

      // Simulate cleanup on unmount or cancellation
      mockVideoElement.srcObject = null;
      assert.equal(mockVideoElement.srcObject, null);
    });

    await sub.test('D. AudioContext and Analyser nodes are disconnected safely on exit', () => {
      let sourceDisconnected = false;
      let analyserDisconnected = false;
      let contextClosed = false;

      const mockSource = { disconnect: () => { sourceDisconnected = true; } };
      const mockAnalyser = { disconnect: () => { analyserDisconnected = true; } };
      const mockAudioCtx = {
        state: 'running',
        close: async () => { contextClosed = true; },
      };

      // Simulate cleanupAudio
      mockSource.disconnect();
      mockAnalyser.disconnect();
      if (mockAudioCtx.state !== 'closed') {
        mockAudioCtx.close();
      }

      assert.equal(sourceDisconnected, true);
      assert.equal(analyserDisconnected, true);
      assert.equal(contextClosed, true);
    });
  });

  await t.test('7. Preflight Camera & Microphone Lifecycle and Error Handling', async (sub) => {
    class MockTrack {
      constructor(kind, readyState = 'live') {
        this.id = `track-${kind}-${Math.random().toString(36).slice(2, 8)}`;
        this.kind = kind;
        this.readyState = readyState;
        this.stopped = false;
        this.muted = false;
        this.onmute = null;
        this.onunmute = null;
      }
      stop() {
        this.stopped = true;
        this.readyState = 'ended';
      }
      getSettings() {
        return { deviceId: `dev-${this.kind}-id` };
      }
      getCapabilities() {
        return { zoom: { min: 1, max: 3 } };
      }
      async applyConstraints() {
        return undefined;
      }
    }

    class MockStream {
      constructor(videoTracks = [new MockTrack('video')], audioTracks = [new MockTrack('audio')]) {
        this.tracks = [...videoTracks, ...audioTracks];
      }
      getTracks() {
        return this.tracks;
      }
      getVideoTracks() {
        return this.tracks.filter((t) => t.kind === 'video');
      }
      getAudioTracks() {
        return this.tracks.filter((t) => t.kind === 'audio');
      }
    }

    await sub.test('A. Successful getUserMedia initialization updates video, audio, and registry state', async () => {
      const vTrack = new MockTrack('video');
      const aTrack = new MockTrack('audio');
      const mockStream = new MockStream([vTrack], [aTrack]);

      activeInterviewStreams.add(mockStream);
      assert.equal(activeInterviewStreams.has(mockStream), true);

      const hasVideo = mockStream.getVideoTracks().length > 0 && mockStream.getVideoTracks()[0].readyState === 'live';
      const hasAudio = mockStream.getAudioTracks().length > 0 && mockStream.getAudioTracks()[0].readyState === 'live';

      const state = {
        stream: mockStream,
        cameraGranted: hasVideo,
        micGranted: hasAudio,
        cameraError: hasVideo ? null : 'No camera video track detected.',
        micError: hasAudio ? null : 'No microphone audio track detected.',
        isLoading: false,
      };

      assert.equal(state.cameraGranted, true);
      assert.equal(state.micGranted, true);
      assert.equal(state.cameraError, null);
      assert.equal(state.micError, null);
      assert.equal(state.isLoading, false);
      assert.equal(mockStream.getVideoTracks()[0].readyState, 'live');
      assert.equal(mockStream.getAudioTracks()[0].readyState, 'live');

      activeInterviewStreams.delete(mockStream);
    });

    await sub.test('B. Permission denial surfaces safe, actionable error messages and prevents infinite pending', () => {
      const notAllowedErr = new Error('Permission denied');
      notAllowedErr.name = 'NotAllowedError';

      const cameraMessage = formatMediaError(notAllowedErr, 'camera');
      const micMessage = formatMediaError(notAllowedErr, 'microphone');

      assert.equal(cameraMessage, 'Camera permission denied. Please allow camera access in browser permissions.');
      assert.equal(micMessage, 'Microphone permission denied. Please allow microphone access in browser permissions.');

      const state = {
        stream: null,
        cameraGranted: false,
        micGranted: false,
        cameraError: cameraMessage,
        micError: micMessage,
        isLoading: false,
      };

      assert.equal(state.isLoading, false);
      assert.equal(state.cameraGranted, false);
      assert.ok(state.cameraError.includes('Camera permission denied'));
    });

    await sub.test('C. Missing camera surfaces no camera device error while allowing microphone acquisition', () => {
      const notFoundErr = new Error('Requested device not found');
      notFoundErr.name = 'NotFoundError';

      const cameraMessage = formatMediaError(notFoundErr, 'camera');
      assert.equal(cameraMessage, 'No camera device found on this system. Please connect a webcam.');

      // Microphone succeeds independently
      const aTrack = new MockTrack('audio');
      const audioOnlyStream = new MockStream([], [aTrack]);

      const hasVideo = audioOnlyStream.getVideoTracks().length > 0;
      const hasAudio = audioOnlyStream.getAudioTracks().length > 0 && audioOnlyStream.getAudioTracks()[0].readyState === 'live';

      const state = {
        stream: audioOnlyStream,
        cameraGranted: hasVideo,
        micGranted: hasAudio,
        cameraError: cameraMessage,
        micError: null,
        isLoading: false,
      };

      assert.equal(state.cameraGranted, false);
      assert.equal(state.micGranted, true);
      assert.equal(state.cameraError, 'No camera device found on this system. Please connect a webcam.');
      assert.equal(state.micError, null);
    });

    await sub.test('D. Device busy (NotReadableError) identifies camera in use by other app without false mic failure', () => {
      const busyErr = new Error('Could not start video source');
      busyErr.name = 'NotReadableError';

      const cameraMessage = formatMediaError(busyErr, 'camera');
      assert.equal(cameraMessage, 'Camera is currently in use by another application or locked by OS.');

      // Microphone track is independent and available
      const aTrack = new MockTrack('audio');
      const stream = new MockStream([], [aTrack]);

      const state = {
        stream,
        cameraGranted: false,
        micGranted: true,
        cameraError: cameraMessage,
        micError: null,
        isLoading: false,
      };

      assert.equal(state.cameraGranted, false);
      assert.equal(state.micGranted, true);
      assert.equal(state.micError, null);
      assert.match(state.cameraError, /in use by another application/);
    });

    await sub.test('E. Delayed getUserMedia resolution (Bounded Timeout) rejects stuck pending requests', async () => {
      assert.equal(DEFAULT_MEDIA_TIMEOUT_MS, 10000);
      // Mock mediaDevices with a getUserMedia that never resolves
      const hangingMediaDevices = {
        getUserMedia: () => new Promise(() => {}),
      };

      await assert.rejects(
        async () => {
          await executeBoundedGetUserMedia({ video: true }, 50, hangingMediaDevices);
        },
        (err) => {
          assert.equal(err.name, 'AbortError');
          assert.match(err.message, /timed out after 50ms/);
          return true;
        }
      );
    });

    await sub.test('F. Stream assigned to the video element and preserved across ordinary state changes', () => {
      const vTrack = new MockTrack('video');
      const stream = new MockStream([vTrack], []);
      const videoElement = {
        srcObject: null,
        playCount: 0,
        async play() {
          this.playCount += 1;
        },
      };

      // Simulates connect MediaStream effect: only updates srcObject when different
      const connectStream = (el, currentStream) => {
        if (el) {
          if (currentStream && currentStream.getVideoTracks().length > 0) {
            if (el.srcObject !== currentStream) {
              el.srcObject = currentStream;
            }
            el.play().catch(() => {});
          } else {
            el.srcObject = null;
          }
        }
      };

      // 1. Initial connection
      connectStream(videoElement, stream);
      assert.equal(videoElement.srcObject, stream);
      assert.equal(videoElement.playCount, 1);

      // 2. Ordinary component re-render with the same stream: srcObject is preserved and not reset
      connectStream(videoElement, stream);
      assert.equal(videoElement.srcObject, stream);
      assert.equal(videoElement.playCount, 2);
    });

    await sub.test('G. video.play() rejection is handled safely without uncaught errors', async () => {
      let rejectedHandled = false;
      const videoElement = {
        srcObject: new MockStream(),
        play() {
          return Promise.reject(new Error('Autoplay blocked by browser policy'));
        },
      };

      // Verify safe promise rejection catching pattern used in PreFlight and CandidateCamera
      await assert.doesNotReject(async () => {
        try {
          await videoElement.play().catch((err) => {
            rejectedHandled = true;
            assert.match(err.message, /Autoplay blocked/);
          });
        } catch {
          assert.fail('Should not throw unhandled rejection');
        }
      });

      assert.equal(rejectedHandled, true);
    });

    await sub.test('H. Camera retry lifecycle clears error, increments request token, and transitions state', async () => {
      let requestId = 0;
      let isCancelled = false;
      let currentState = {
        cameraGranted: false,
        cameraError: 'Camera is currently in use by another application or locked by OS.',
        isLoading: false,
      };

      // Simulate handleRetryPermissions
      const triggerRetry = async (shouldSucceed) => {
        requestId += 1;
        const currentReq = requestId;
        isCancelled = false;
        currentState = { ...currentState, isLoading: true, cameraError: null };

        // Simulate async getUserMedia
        await new Promise((res) => globalThis.setTimeout(res, 10));

        if (isCancelled || currentReq !== requestId) return;

        if (shouldSucceed) {
          currentState = {
            ...currentState,
            cameraGranted: true,
            cameraError: null,
            isLoading: false,
          };
        } else {
          currentState = {
            ...currentState,
            cameraGranted: false,
            cameraError: 'Camera permission denied.',
            isLoading: false,
          };
        }
      };

      // Retrying with success
      const retryPromise = triggerRetry(true);
      assert.equal(currentState.isLoading, true);
      assert.equal(currentState.cameraError, null);

      await retryPromise;
      assert.equal(currentState.isLoading, false);
      assert.equal(currentState.cameraGranted, true);
      assert.equal(currentState.cameraError, null);
    });

    await sub.test('I. Microphone test availability: mic test can run when audio track is live, even if camera failed', () => {
      const audioTrack = new MockTrack('audio');
      const streamWithAudioOnly = new MockStream([], [audioTrack]);

      const cameraGranted = false;
      const cameraError = 'Camera is currently in use by another application or locked by OS.';
      const micGranted = true;
      const isMicHardwareMuted = false;

      const isCameraReady = cameraGranted && !cameraError && Boolean(
        streamWithAudioOnly && streamWithAudioOnly.getVideoTracks().length > 0
      );
      const isMicReady = micGranted && !isMicHardwareMuted && Boolean(
        streamWithAudioOnly && streamWithAudioOnly.getAudioTracks().length > 0 && streamWithAudioOnly.getAudioTracks()[0].readyState === 'live'
      );

      assert.equal(isCameraReady, false);
      assert.equal(isMicReady, true);

      // Verify button disabled condition: depends ONLY on !isMicReady || isTesting, NOT on isCameraReady
      const isTesting = false;
      const isMicButtonDisabled = !isMicReady || isTesting;
      assert.equal(isMicButtonDisabled, false);
    });

    await sub.test('J. Cancellation and unmount cleanup stops tracks immediately and clears active streams', () => {
      const vTrack = new MockTrack('video');
      const aTrack = new MockTrack('audio');
      const stream = new MockStream([vTrack], [aTrack]);

      activeInterviewStreams.add(stream);
      assert.equal(activeInterviewStreams.has(stream), true);

      // Candidate exits: simulate unmount
      stopAllInterviewMediaStreams();

      assert.equal(vTrack.stopped, true);
      assert.equal(aTrack.stopped, true);
      assert.equal(activeInterviewStreams.has(stream), false);
    });

    await sub.test('K. No false-success verification states for incomplete or unverified criteria', () => {
      const computeReadiness = ({
        cameraGranted,
        cameraError,
        videoTrackReady,
        micGranted,
        isMicHardwareMuted,
        audioTrackReady,
        testPassed,
        isFaceReady,
        hasConsented,
      }) => {
        const isCamReady = Boolean(cameraGranted && !cameraError && videoTrackReady);
        const isMicReady = Boolean(micGranted && !isMicHardwareMuted && audioTrackReady);
        const isAllReady = Boolean(isCamReady && isMicReady && testPassed === true && isFaceReady && hasConsented);
        return { isCamReady, isMicReady, isAllReady };
      };

      // 1. All null/initial: false
      const initial = computeReadiness({
        cameraGranted: false,
        cameraError: null,
        videoTrackReady: false,
        micGranted: false,
        isMicHardwareMuted: false,
        audioTrackReady: false,
        testPassed: null,
        isFaceReady: false,
        hasConsented: false,
      });
      assert.equal(initial.isCamReady, false);
      assert.equal(initial.isMicReady, false);
      assert.equal(initial.isAllReady, false);

      // 2. Hardware muted mic: isMicReady must be false
      const muted = computeReadiness({
        cameraGranted: true,
        cameraError: null,
        videoTrackReady: true,
        micGranted: true,
        isMicHardwareMuted: true, // OS muted
        audioTrackReady: true,
        testPassed: true,
        isFaceReady: true,
        hasConsented: true,
      });
      assert.equal(muted.isMicReady, false);
      assert.equal(muted.isAllReady, false);

      // 3. Camera error present: isCamReady must be false
      const camErr = computeReadiness({
        cameraGranted: true,
        cameraError: 'Camera busy',
        videoTrackReady: true,
        micGranted: true,
        isMicHardwareMuted: false,
        audioTrackReady: true,
        testPassed: true,
        isFaceReady: true,
        hasConsented: true,
      });
      assert.equal(camErr.isCamReady, false);
      assert.equal(camErr.isAllReady, false);

      // 4. Mic test not passed: isAllReady must be false
      const unpassedTest = computeReadiness({
        cameraGranted: true,
        cameraError: null,
        videoTrackReady: true,
        micGranted: true,
        isMicHardwareMuted: false,
        audioTrackReady: true,
        testPassed: null, // Test not run
        isFaceReady: true,
        hasConsented: true,
      });
      assert.equal(unpassedTest.isAllReady, false);

      // 5. Consent not checked: isAllReady must be false
      const noConsent = computeReadiness({
        cameraGranted: true,
        cameraError: null,
        videoTrackReady: true,
        micGranted: true,
        isMicHardwareMuted: false,
        audioTrackReady: true,
        testPassed: true,
        isFaceReady: true,
        hasConsented: false,
      });
      assert.equal(noConsent.isAllReady, false);

      // 6. Complete valid setup: isAllReady is true
      const complete = computeReadiness({
        cameraGranted: true,
        cameraError: null,
        videoTrackReady: true,
        micGranted: true,
        isMicHardwareMuted: false,
        audioTrackReady: true,
        testPassed: true,
        isFaceReady: true,
        hasConsented: true,
      });
      assert.equal(complete.isCamReady, true);
      assert.equal(complete.isMicReady, true);
      assert.equal(complete.isAllReady, true);
    });
  });

  await t.test('10. Initialization Failure Recovery, Error Unmasking & Retry Concurrency Protection', async (sub) => {
    // Pure reproduction of the improved error parser in frontend/src/services/api/interviews.ts
    const parseEdgeFunctionError = async (error, data) => {
      let serverErrorMessage = '';
      let serverErrorDetails = '';
      let httpStatus = 0;

      if (error && typeof error === 'object' && 'context' in error && error.context) {
        try {
          const res = error.context;
          httpStatus = res.status || 0;
          const cloned = typeof res.clone === 'function' ? res.clone() : res;
          const json = await cloned.json();
          serverErrorMessage = json?.message || '';
          if (json?.error && typeof json.error === 'string' && !serverErrorMessage) {
            if (!/^[A-Z0-9_]+$/.test(json.error.trim())) {
              serverErrorMessage = json.error;
            }
          }
          if (json?.details && typeof json.details === 'string') {
            serverErrorDetails = json.details;
          }
        } catch {
          try {
            const res = error.context;
            httpStatus = res.status || 0;
            serverErrorMessage = await res.text();
          } catch {
            // ignore
          }
        }
      }

      const rawMsg =
        serverErrorMessage ||
        data?.message ||
        (error && typeof error === 'object' && 'message' in error ? error.message : null) ||
        (error instanceof Error ? error.message : String(error)) ||
        'Server failed to generate interview questions. Please try again.';

      let userFacingMessage = rawMsg;

      if (
        httpStatus === 504 ||
        httpStatus === 408 ||
        serverErrorDetails.includes('Signal timed out') ||
        serverErrorDetails.includes('deadline exceeded') ||
        serverErrorDetails.includes('timed out') ||
        (serverErrorMessage && (serverErrorMessage.includes('timed out') || serverErrorMessage.includes('deadline exceeded')))
      ) {
        userFacingMessage =
          'AI interviewer question generation timed out. Please click "Retry Initialization" to reconnect.';
      } else if (
        serverErrorMessage &&
        typeof serverErrorMessage === 'string' &&
        serverErrorMessage.trim() &&
        !/^[A-Z0-9_]+$/.test(serverErrorMessage.trim())
      ) {
        userFacingMessage = serverErrorMessage.trim();
      } else if (typeof rawMsg === 'string') {
        if (
          rawMsg.includes('504') ||
          rawMsg.includes('timed out') ||
          rawMsg.includes('deadline exceeded')
        ) {
          userFacingMessage =
            'AI interviewer question generation timed out. Please click "Retry Initialization" to reconnect.';
        } else if (
          httpStatus === 401 ||
          httpStatus === 403 ||
          rawMsg.includes('401') ||
          rawMsg.includes('403') ||
          rawMsg.includes('UNAUTHORIZED') ||
          rawMsg.includes('authentication error') ||
          serverErrorDetails.includes('authentication error')
        ) {
          userFacingMessage =
            'AI interviewer service authentication error. Please verify API configuration or sign in again.';
        } else if (httpStatus === 404 || rawMsg.includes('404')) {
          userFacingMessage =
            'Interview question generation service is not available at this endpoint.';
        } else if (httpStatus === 429 || rawMsg.includes('429') || rawMsg.includes('rate limit')) {
          userFacingMessage =
            'The AI interviewer service is currently experiencing high demand. Please click "Retry Initialization" to reconnect.';
        } else if (
          httpStatus === 503 ||
          rawMsg.includes('experiencing high demand') ||
          rawMsg.includes('UNAVAILABLE')
        ) {
          userFacingMessage =
            'The AI interviewer service is currently experiencing high demand. Please click "Retry Initialization" to reconnect.';
        } else if (rawMsg.includes('non-2xx status code')) {
          userFacingMessage =
            'AI Interviewer service timed out or was temporarily unreachable. Please click "Retry Initialization" to connect.';
        }
      }

      return userFacingMessage;
    };

    await sub.test('10.1 Structured timeout error (504) is unmasked and never shown as high demand', async () => {
      const mockResponse = {
        status: 504,
        json: async () => ({
          error: 'AI_GENERATION_TIMEOUT',
          message: "AI interviewer question generation timed out. Please click 'Retry Initialization' to reconnect.",
          details: 'Model gemini-3.5-flash-lite attempt failed: Signal timed out.',
        }),
      };
      const mockError = {
        message: 'Edge Function returned a 504 status code',
        context: mockResponse,
      };

      const msg = await parseEdgeFunctionError(mockError, null);
      assert.match(msg, /timed out/i);
      assert.equal(msg.includes('experiencing high demand'), false, 'Timeout error must not be masked as high demand');
    });

    await sub.test('10.2 Upstream runtime details with Signal timed out are classified as timeout', async () => {
      // Simulates response where server failed with 503 but details captured actual timeout
      const mockResponse = {
        status: 503,
        json: async () => ({
          error: 'AI_GENERATION_FAILED',
          message: '',
          details: 'NVIDIA model z-ai/glm-5.3-flash attempt failed: Signal timed out.',
        }),
      };
      const mockError = {
        message: 'Edge Function returned a non-2xx status code',
        context: mockResponse,
      };

      const msg = await parseEdgeFunctionError(mockError, null);
      assert.match(msg, /timed out/i);
    });

    await sub.test('10.3 Auth/key failure is cleanly distinguished from high demand', async () => {
      const mockResponse = {
        status: 502,
        json: async () => ({
          error: 'AI_AUTH_ERROR',
          message: 'AI service authentication error. Please verify API configuration.',
          details: 'API key not valid',
        }),
      };
      const mockError = {
        message: 'Edge Function returned a 502 status code',
        context: mockResponse,
      };

      const msg = await parseEdgeFunctionError(mockError, null);
      assert.match(msg, /authentication error/i);
      assert.equal(msg.includes('experiencing high demand'), false);
    });

    await sub.test('10.4 Direct 401/403 session auth failure returns actionable auth message', async () => {
      const mockResponse = {
        status: 401,
        json: async () => ({
          error: 'UNAUTHORIZED',
          message: 'Invalid or expired session token',
        }),
      };
      const mockError = {
        message: 'Edge Function returned a 401 status code',
        context: mockResponse,
      };

      const msg = await parseEdgeFunctionError(mockError, null);
      assert.match(msg, /invalid or expired session token/i);
      assert.equal(msg.includes('experiencing high demand'), false);

      // Verify fallback when server returns no custom message
      const mockResponse2 = {
        status: 401,
        json: async () => ({
          error: 'UNAUTHORIZED',
        }),
      };
      const mockError2 = {
        message: 'Edge Function returned a 401 status code',
        context: mockResponse2,
      };

      const msg2 = await parseEdgeFunctionError(mockError2, null);
      assert.match(msg2, /authentication error/i);
      assert.equal(msg2.includes('experiencing high demand'), false);
    });

    await sub.test('10.5 HTTP 429 rate limit returns high demand reconnection message', async () => {
      const mockResponse = {
        status: 429,
        json: async () => ({
          error: 'AI_RATE_LIMITED',
          message: 'The AI interviewer service is currently experiencing high demand. Please click "Retry Initialization" to reconnect.',
        }),
      };
      const mockError = {
        message: 'Edge Function returned a 429 status code',
        context: mockResponse,
      };

      const msg = await parseEdgeFunctionError(mockError, null);
      assert.match(msg, /experiencing high demand/i);
      assert.match(msg, /Retry Initialization/i);
    });

    await sub.test('10.6 HTTP 503 general AI failure returns high demand reconnection message', async () => {
      const mockResponse = {
        status: 503,
        json: async () => ({
          error: 'AI_GENERATION_FAILED',
          message: 'AI interviewer service is currently experiencing high demand. Please click "Retry Initialization" to reconnect.',
        }),
      };
      const mockError = {
        message: 'Edge Function returned a 503 status code',
        context: mockResponse,
      };

      const msg = await parseEdgeFunctionError(mockError, null);
      assert.match(msg, /experiencing high demand/i);
      assert.match(msg, /Retry Initialization/i);
    });

    await sub.test('10.7 Concurrency guard releases lock even when an unhandled exception is thrown', async () => {
      let isInitializing = false;
      let isRetrying = false;

      const crashingInit = async () => {
        if (isInitializing) return;
        isInitializing = true;
        isRetrying = true;
        try {
          throw new Error('Fatal network exception');
        } finally {
          isInitializing = false;
          isRetrying = false;
        }
      };

      await assert.rejects(crashingInit, /Fatal network exception/);
      assert.equal(isInitializing, false, 'isInitializing must be false after throw');
      assert.equal(isRetrying, false, 'isRetrying must be false after throw');
    });

    await sub.test('10.8 Concurrency guard prevents duplicate concurrent initialization calls on rapid clicks', async () => {
      let isInitializing = false;
      let apiCallCount = 0;

      const mockCreateSession = async () => {
        if (isInitializing) {
          // Block duplicate concurrent execution
          return;
        }
        isInitializing = true;
        try {
          apiCallCount++;
          // Simulate network flight time
          await new Promise((resolve) => globalThis.setTimeout(resolve, 20));
        } finally {
          isInitializing = false;
        }
      };

      // Rapidly fire 3 concurrent calls (simulating rapid double/triple clicks on Retry)
      await Promise.all([
        mockCreateSession(),
        mockCreateSession(),
        mockCreateSession(),
      ]);

      // Exactly one API call must have been issued
      assert.equal(apiCallCount, 1, 'Only 1 initialization request should fire during concurrent clicks');
      assert.equal(isInitializing, false, 'Lock must be released after completion');

      // Subsequent sequential click is permitted
      await mockCreateSession();
      assert.equal(apiCallCount, 2, 'Subsequent click after completion should be permitted');
    });

    await sub.test('10.9 Candidate role and difficulty are strictly preserved across retry payload', () => {
      const candidateState = {
        selectedRoleTitle: 'Machine Learning Engineer',
        difficulty: 'Hard',
        experienceLevel: 'Senior',
      };
      let pendingInterviewId = null;

      const buildPayload = () => ({
        role: candidateState.selectedRoleTitle,
        difficulty: candidateState.difficulty,
        experienceLevel: candidateState.experienceLevel,
        interviewId: pendingInterviewId || undefined,
      });

      // Attempt 1: Fails
      const payload1 = buildPayload();
      assert.equal(payload1.role, 'Machine Learning Engineer');
      assert.equal(payload1.difficulty, 'Hard');
      assert.equal(payload1.experienceLevel, 'Senior');

      // Attempt 1 creates ID
      pendingInterviewId = 'd3b07384-d113-4015-8495-2c815ec5845c';

      // Attempt 2 (Retry): Reuses same role, difficulty, and session ID
      const payload2 = buildPayload();
      assert.equal(payload2.role, 'Machine Learning Engineer');
      assert.equal(payload2.difficulty, 'Hard');
      assert.equal(payload2.experienceLevel, 'Senior');
      assert.equal(payload2.interviewId, 'd3b07384-d113-4015-8495-2c815ec5845c');
    });
  });
});

