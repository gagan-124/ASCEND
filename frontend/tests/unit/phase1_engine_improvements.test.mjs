import test from 'node:test';
import assert from 'node:assert/strict';

import { DeviceProctoringTracker } from '../../src/features/interview/utils/deviceProctoring.ts';
import {
  SpeechRecognitionCoordinator,
  TranscriptProcessor,
} from '../../src/features/interview/hooks/useSpeechRecognition.ts';
import { useInterviewStore } from '../../src/stores/interviewStore.ts';
import { AnswerSubmissionCoordinator } from '../../src/features/interview/utils/answerSubmission.ts';
import { shouldInterceptEscape } from '../../src/features/interview/utils/keyboardTermination.ts';

// Mock SpeechRecognition for coordinator tests
class MockSpeechRecognitionInstance {
  static instances = [];

  constructor() {
    this.continuous = true;
    this.interimResults = true;
    this.lang = 'en-US';
    this.onstart = null;
    this.onresult = null;
    this.onerror = null;
    this.onend = null;
    this.started = false;
    this.stopped = false;
    this.aborted = false;
    MockSpeechRecognitionInstance.instances.push(this);
  }

  start() {
    this.started = true;
    // Synchronously mark started and trigger onstart
    if (this.onstart) {
      this.onstart();
    }
  }

  stop() {
    this.stopped = true;
    if (this.onend) {
      this.onend();
    }
  }

  abort() {
    this.aborted = true;
  }
}

test('ASCEND Phase 1 Engine Improvements Regression Suite', async (t) => {
  // --------------------------------------------------------------------------
  // AREA 1: Face-absence proctoring enforcement (P0)
  // --------------------------------------------------------------------------
  await t.test('1. Face absence proctoring lifecycle & sustained absence enforcement', async (t1) => {
    await t1.test('A. Camera must be armed before face absence records any violation', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      const res = tracker.recordSustainedFaceViolation('NO_FACE');
      assert.equal(res.isNewViolation, false, 'Unarmed camera must not record face violations');
      assert.equal(tracker.getViolationCount(), 0);
    });

    await t1.test('B. Sustained face absence records violation after grace period', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      tracker.armCamera();

      const res = tracker.recordSustainedFaceViolation('NO_FACE');
      assert.equal(res.isNewViolation, true, 'First sustained absence records violation 1');
      assert.equal(res.violationCount, 1);
      assert.equal(tracker.getViolationCount(), 1);
      assert.match(res.warningMessage, /No face detected/);
    });

    await t1.test('C. Continuous absence without allowSubsequent or cooldown does not duplicate', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      tracker.armCamera();

      const res1 = tracker.recordSustainedFaceViolation('NO_FACE');
      assert.equal(res1.isNewViolation, true);

      // Immediate subsequent call without allowSubsequent flag is ignored
      const res2 = tracker.recordSustainedFaceViolation('NO_FACE');
      assert.equal(res2.isNewViolation, false);
      assert.equal(tracker.getViolationCount(), 1);
    });

    await t1.test('D. Continuous absence with allowSubsequent increments count past cooldown and terminates on 4th', () => {
      let terminatedReason = null;
      let terminationCount = 0;

      const tracker = new DeviceProctoringTracker({
        persistState: false,
        onTerminated: (reason) => {
          terminatedReason = reason;
          terminationCount += 1;
        },
      });
      tracker.armCamera();

      // Violation 1 (initial sustained absence after grace period)
      const v1 = tracker.recordSustainedFaceViolation('NO_FACE');
      assert.equal(v1.violationCount, 1);
      assert.equal(v1.isTerminated, false);

      // Force timestamp back by 10s to simulate cooldown passage
      tracker['lastFaceViolationTimestamp'] = Date.now() - 10000;

      // Violation 2 (continuous absence after cooldown)
      const v2 = tracker.recordSustainedFaceViolation('NO_FACE', { allowSubsequent: true });
      assert.equal(v2.violationCount, 2);
      assert.equal(v2.isTerminated, false);

      // Force timestamp back by 10s
      tracker['lastFaceViolationTimestamp'] = Date.now() - 10000;

      // Violation 3
      const v3 = tracker.recordSustainedFaceViolation('NO_FACE', { allowSubsequent: true });
      assert.equal(v3.violationCount, 3);
      assert.equal(v3.isTerminated, false);

      // Force timestamp back by 10s
      tracker['lastFaceViolationTimestamp'] = Date.now() - 10000;

      // Violation 4: Must terminate interview!
      const v4 = tracker.recordSustainedFaceViolation('NO_FACE', { allowSubsequent: true });
      assert.equal(v4.violationCount, 4);
      assert.equal(v4.isTerminated, true);
      assert.equal(tracker.isInterviewTerminated(), true);
      assert.equal(terminatedReason, 'PROCTORING_LIMIT_EXCEEDED');
      assert.equal(terminationCount, 1, 'Termination must fire exactly once');

      // Subsequent absence calls when terminated return isTerminated: true without extra events
      const v5 = tracker.recordSustainedFaceViolation('NO_FACE', { allowSubsequent: true });
      assert.equal(v5.isNewViolation, false);
      assert.equal(terminationCount, 1);
    });

    await t1.test('E. Candidate returning before grace period cancels violation', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      tracker.armCamera();

      // Simulated React effect behavior:
      // When face disappears, grace timer is started. If candidate returns before timer expires,
      // recoverFacePresence is called and no violation is submitted.
      tracker.recoverFacePresence();
      assert.equal(tracker.getViolationCount(), 0, 'No violation recorded if face returns in grace period');
    });

    await t1.test('F. Candidate recovering after violation preserves count and allows new cycle', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      tracker.armCamera();

      const v1 = tracker.recordSustainedFaceViolation('NO_FACE');
      assert.equal(v1.violationCount, 1);

      // Candidate returns
      tracker.recoverFacePresence();
      assert.equal(tracker.getViolationCount(), 1, 'Recovery must NOT erase previous violation count');
      assert.equal(tracker.isFaceViolationReportedState(), false);

      // Later disappears again
      const v2 = tracker.recordSustainedFaceViolation('NO_FACE');
      assert.equal(v2.violationCount, 2);
    });
  });

  // --------------------------------------------------------------------------
  // AREA 2: Camera and microphone intentional disable enforcement (P0)
  // --------------------------------------------------------------------------
  await t.test('2. Intentional device disable policy & shared counter integrity', async (t2) => {
    await t2.test('A. Camera and microphone disable actions share the single violation counter', () => {
      let terminatedReason = null;
      const tracker = new DeviceProctoringTracker({
        persistState: false,
        onTerminated: (reason) => {
          terminatedReason = reason;
        },
      });
      tracker.armCamera();

      // Action 1: Disable camera
      const r1 = tracker.recordIntentionalCameraDisable();
      assert.equal(r1.violationCount, 1);

      // Re-enable camera and wait out debounce
      tracker.reEnableCamera();
      tracker['lastCameraDisableTime'] = 0;
      tracker['lastMicDisableTime'] = 0;

      // Action 2: Mute mic
      const r2 = tracker.recordIntentionalMicDisable();
      assert.equal(r2.violationCount, 2, 'Mic mute increments shared counter to 2');

      // Re-enable mic
      tracker.reEnableMic();
      tracker['lastCameraDisableTime'] = 0;
      tracker['lastMicDisableTime'] = 0;

      // Action 3: Face absence
      tracker['lastFaceViolationTimestamp'] = Date.now() - 10000;
      const r3 = tracker.recordSustainedFaceViolation('NO_FACE');
      assert.equal(r3.violationCount, 3, 'Face absence increments shared counter to 3');

      // Action 4: Disable camera again -> 4th violation terminates
      tracker['lastCameraDisableTime'] = 0;
      const r4 = tracker.recordIntentionalCameraDisable();
      assert.equal(r4.violationCount, 4);
      assert.equal(r4.isTerminated, true);
      assert.equal(terminatedReason, 'PROCTORING_LIMIT_EXCEEDED');
    });

    await t2.test('B. Rapid toggling (< 400ms) is debounced to prevent duplicate violations', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      tracker.armCamera();

      const r1 = tracker.recordIntentionalCameraDisable();
      assert.equal(r1.isNewViolation, true);
      assert.equal(tracker.getViolationCount(), 1);

      // Immediate second toggle without delay
      const r2 = tracker.recordIntentionalCameraDisable();
      assert.equal(r2.isNewViolation, false, 'Rapid camera toggle within debounce window must be rejected');
      assert.equal(tracker.getViolationCount(), 1);

      const m1 = tracker.recordIntentionalMicDisable();
      assert.equal(m1.isNewViolation, true);
      assert.equal(tracker.getViolationCount(), 2);

      const m2 = tracker.recordIntentionalMicDisable();
      assert.equal(m2.isNewViolation, false, 'Rapid mic toggle within debounce window must be rejected');
      assert.equal(tracker.getViolationCount(), 2);
    });

    await t2.test('C. Hardware errors and disconnects never increment proctoring violations', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      tracker.armCamera();

      tracker.handleHardwareEvent('disconnected');
      tracker.handleHardwareEvent('permission_denied');
      tracker.handleHardwareEvent('error');
      tracker.handleHardwareEvent('vad_pause');
      tracker.handleHardwareEvent('tab_switch');

      assert.equal(tracker.getViolationCount(), 0, 'Hardware events must never increment violation counter');
    });
  });

  // --------------------------------------------------------------------------
  // AREA 3: Dismissible proctoring warnings (P1)
  // --------------------------------------------------------------------------
  await t.test('3. Dismissible proctoring warning notifications & state sync', async (t3) => {
    await t3.test('A. Warning is dismissible and getLastWarningMessage returns null after acknowledgement', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      tracker.armCamera();

      tracker.recordIntentionalCameraDisable();
      assert.equal(tracker.getViolationCount(), 1);

      const msgBefore = tracker.getLastWarningMessage();
      assert.ok(msgBefore && msgBefore.includes('1/4'), 'Warning message must be visible initially');

      // Candidate dismisses popup
      tracker.acknowledgeWarning();
      assert.equal(tracker.getAcknowledgedViolationIndex(), 1);
      assert.equal(tracker.getViolationCount(), 1, 'Acknowledging warning must NOT clear violation history');

      const msgAfter = tracker.getLastWarningMessage();
      assert.equal(msgAfter, null, 'Warning message must be null after dismissal');
    });

    await t3.test('B. Unrelated re-renders do not recreate dismissed warning for the same violation count', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      tracker.armCamera();
      tracker.recordIntentionalCameraDisable();
      tracker.acknowledgeWarning();

      // Simulate 5 React re-renders inspecting getLastWarningMessage
      for (let i = 0; i < 5; i++) {
        assert.equal(tracker.getLastWarningMessage(), null, `Render ${i + 1} must not restore dismissed warning`);
      }
    });

    await t3.test('C. New subsequent violation re-displays a new warning banner', () => {
      const tracker = new DeviceProctoringTracker({ persistState: false });
      tracker.armCamera();
      tracker.recordIntentionalCameraDisable();
      tracker.acknowledgeWarning();
      assert.equal(tracker.getLastWarningMessage(), null);

      // Candidate commits violation 2
      tracker.reEnableCamera();
      tracker['lastCameraDisableTime'] = 0;
      tracker.recordIntentionalMicDisable();
      assert.equal(tracker.getViolationCount(), 2);

      const newMsg = tracker.getLastWarningMessage();
      assert.ok(newMsg && newMsg.includes('2/4'), 'New violation must display new warning message');
    });
  });

  // --------------------------------------------------------------------------
  // AREA 4: Speech recognition lifecycle (P1)
  // --------------------------------------------------------------------------
  await t.test('4. Speech recognition lifecycle, natural silence recovery & error handling', async (t4) => {
    await t4.test('A. Natural silence pauses recover past the old 5-restart cap', async () => {
      MockSpeechRecognitionInstance.instances = [];
      const coordinator = new SpeechRecognitionCoordinator({
        getConstructor: () => MockSpeechRecognitionInstance,
      });

      coordinator.start();
      assert.equal(coordinator.getIsListening(), true);

      // Simulate 8 natural silence pauses (onend triggered without speech)
      for (let i = 0; i < 8; i++) {
        const inst = coordinator.getActiveRecognition();
        assert.ok(inst, `Recognition instance ${i + 1} must be active`);
        // Trigger onend (natural silence termination)
        inst.onend?.();
        // Wait for restart timer (50ms)
        await new Promise((r) => globalThis.setTimeout(r, 65));
        assert.equal(
          coordinator.getIsIntentionalStop(),
          false,
          `Coordinator must remain active after pause ${i + 1}`
        );
      }

      coordinator.stop();
      assert.equal(coordinator.getIsListening(), false);
    });

    await t4.test('B. Successful recognition onresult resets error and restart counters', async () => {
      MockSpeechRecognitionInstance.instances = [];
      const coordinator = new SpeechRecognitionCoordinator({
        getConstructor: () => MockSpeechRecognitionInstance,
      });

      coordinator.start();
      const inst = coordinator.getActiveRecognition();

      // Trigger result
      inst.onresult?.({
        results: [
          Object.assign([{ transcript: 'Hello world' }], { isFinal: true }),
        ],
        resultIndex: 0,
      });

      assert.equal(coordinator.getRestartCount(), 0);
      assert.equal(coordinator.getConsecutiveErrorCount(), 0);
      coordinator.stop();
    });

    await t4.test('C. Permission denial (not-allowed) immediately stops coordinator without retry loop', async () => {
      MockSpeechRecognitionInstance.instances = [];
      let reportedError = null;
      const coordinator = new SpeechRecognitionCoordinator({
        getConstructor: () => MockSpeechRecognitionInstance,
        onError: (err) => {
          reportedError = err;
        },
      });

      coordinator.start();
      const inst = coordinator.getActiveRecognition();

      // Trigger permission denied
      inst.onerror?.({ error: 'not-allowed' });

      assert.equal(coordinator.getIsIntentionalStop(), true, 'Must stop intentionally on not-allowed');
      assert.equal(coordinator.getIsListening(), false);
      assert.match(reportedError, /permission denied/i);
    });

    await t4.test('D. Repeated unrecoverable errors halt cleanly when reaching maxConsecutiveErrors', async () => {
      MockSpeechRecognitionInstance.instances = [];
      let reportedError = null;
      const coordinator = new SpeechRecognitionCoordinator({
        getConstructor: () => MockSpeechRecognitionInstance,
        onError: (err) => {
          reportedError = err;
        },
      });

      coordinator.start();

      // 5 consecutive network errors
      for (let i = 0; i < 5; i++) {
        let inst = coordinator.getActiveRecognition();
        while (!inst) {
          await new Promise((r) => globalThis.setTimeout(r, 20));
          inst = coordinator.getActiveRecognition();
        }
        inst.onerror?.({ error: 'network' });
        inst.onend?.();
      }

      assert.equal(coordinator.getIsIntentionalStop(), true);
      assert.match(reportedError, /ended unexpectedly after repeated errors/);
    });

    await t4.test('E. Stop synchronously flushes pending interim text', () => {
      const processor = new TranscriptProcessor();
      const coordinator = new SpeechRecognitionCoordinator(
        { getConstructor: () => MockSpeechRecognitionInstance },
        processor
      );

      coordinator.start();
      const token = coordinator.getCurrentToken();

      // Add finalized chunk and interim chunk
      processor.processResults(
        [
          Object.assign([{ transcript: 'I have experience with' }], { isFinal: true }),
          Object.assign([{ transcript: 'distributed systems' }], { isFinal: false }),
        ],
        token
      );

      assert.equal(processor.getFinal(), 'I have experience with');
      assert.equal(processor.getInterim(), 'distributed systems');

      // Stop must flush interim
      const flushed = coordinator.stop();
      assert.equal(flushed, 'I have experience with distributed systems');
      assert.equal(processor.getInterim(), '');
    });
  });

  // --------------------------------------------------------------------------
  // AREA 5: Candidate answer persistence & store integration (P1)
  // --------------------------------------------------------------------------
  await t.test('5. Candidate answer persistence in store & conversational availability', async (t5) => {
    await t5.test('A. setQuestionAnswer updates question candidateResponse in Zustand store', () => {
      const store = useInterviewStore.getState();
      const mockQuestions = [
        { id: 'q-1', text: 'Explain React hooks.', category: 'technical', difficulty: 'medium' },
        { id: 'q-2', text: 'Explain event loop.', category: 'technical', difficulty: 'medium' },
      ];

      store.setSession('session-101', mockQuestions);
      assert.equal(useInterviewStore.getState().questions[0].candidateResponse, undefined);

      useInterviewStore.getState().setQuestionAnswer('q-1', 'Hooks let you use state in functions.');
      const updated = useInterviewStore.getState().questions;
      assert.equal(updated[0].candidateResponse, 'Hooks let you use state in functions.');
      assert.equal(updated[1].candidateResponse, undefined);
    });

    await t5.test('B. Subsequent question can access previous question answer', () => {
      const qIndex = 1;
      const questions = useInterviewStore.getState().questions;
      const previousAnswer = qIndex > 0 ? questions[qIndex - 1]?.candidateResponse : null;

      assert.equal(previousAnswer, 'Hooks let you use state in functions.');
    });

    await t5.test('C. AnswerSubmissionCoordinator prevents concurrent submissions and retains draft on failure', () => {
      const coordinator = new AnswerSubmissionCoordinator();

      assert.equal(coordinator.startSubmission(), true);
      assert.equal(coordinator.startSubmission(), false, 'Concurrent submission must be blocked');

      const { answer } = coordinator.prepareAnswer({
        flushedSpeech: '',
        candidateLiveAnswer: 'My in-progress answer',
        speechTranscript: '',
        questionElapsedSeconds: 15,
      });
      assert.equal(answer, 'My in-progress answer');

      // Failure retains draft
      coordinator.handleFailure('Network timeout');
      assert.equal(coordinator.isCurrentlySubmitting(), false);
      assert.equal(coordinator.getRetainedAnswer(), 'My in-progress answer');

      // Retry reuses draft
      assert.equal(coordinator.startSubmission(), true);
      const retry = coordinator.prepareAnswer({
        flushedSpeech: '',
        candidateLiveAnswer: '',
        speechTranscript: '',
        questionElapsedSeconds: 20,
      });
      assert.equal(retry.answer, 'My in-progress answer');

      // Success clears draft
      coordinator.handleSuccess();
      assert.equal(coordinator.getRetainedAnswer(), null);
    });
  });

  // --------------------------------------------------------------------------
  // AREA 6: Escape-key interview termination (P1)
  // --------------------------------------------------------------------------
  await t.test('6. Escape key modal interception & termination confirmation', async (t6) => {
    await t6.test('A. Intercepts Escape in active room when modal is not already open', () => {
      const event = { key: 'Escape', target: { tagName: 'DIV' } };
      const intercept = shouldInterceptEscape(event, { isRoomActive: true, isModalOpen: false });
      assert.equal(intercept, true);
    });

    await t6.test('B. Does NOT intercept Escape when candidate is typing in input or textarea', () => {
      const inputEvent = { key: 'Escape', target: { tagName: 'INPUT' } };
      assert.equal(shouldInterceptEscape(inputEvent, { isRoomActive: true, isModalOpen: false }), false);

      const textareaEvent = { key: 'Escape', target: { tagName: 'TEXTAREA' } };
      assert.equal(shouldInterceptEscape(textareaEvent, { isRoomActive: true, isModalOpen: false }), false);
    });

    await t6.test('C. Does NOT open a second modal if modal is already open', () => {
      const event = { key: 'Escape', target: { tagName: 'DIV' } };
      assert.equal(shouldInterceptEscape(event, { isRoomActive: true, isModalOpen: true }), false);
    });

    await t6.test('D. Pressing Escape while modal is open triggers cancelation in event handler', () => {
      let modalOpen = true;
      const cancelModal = () => {
        modalOpen = false;
      };

      // Simulated InterviewRoom handleKeyDown behavior:
      const handleKeyDown = (e) => {
        if (modalOpen && (e.key === 'Escape' || e.key === 'Esc')) {
          cancelModal();
          return;
        }
        if (shouldInterceptEscape(e, { isRoomActive: true, isModalOpen: modalOpen })) {
          modalOpen = true;
        }
      };

      handleKeyDown({ key: 'Escape' });
      assert.equal(modalOpen, false, 'Pressing Escape on open modal must cancel it');
    });
  });
});
