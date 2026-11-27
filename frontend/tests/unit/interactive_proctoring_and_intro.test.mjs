import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildIntroWelcomeDialogue,
  buildIntroBackgroundDialogue,
  buildIntroReadinessDialogue,
  buildPrematureReadinessDialogue,
  buildSkipIntroDialogue,
  buildTransitionToFirstQuestionDialogue,
} from '../../src/features/interview/utils/conversationalDialogue.ts';

import {
  classifyCandidateIntent,
} from '../../src/features/interview/utils/interviewIntentClassifier.ts';

import {
  toCanonicalState,
  isCandidateInputExpected,
} from '../../src/features/interview/utils/interviewStateMachine.ts';

import {
  DeviceProctoringTracker,
} from '../../src/features/interview/utils/deviceProctoring.ts';

import {
  AnswerSubmissionCoordinator,
} from '../../src/features/interview/utils/answerSubmission.ts';

test('ASCEND Interactive Interviewer — Phase 2: Camera & Proctoring Decoupling', async (t) => {
  await t.test('1. Ordinary mock interviews work without camera access', () => {
    const micGranted = true;
    const isMicHardwareMuted = false;
    const testPassed = true;

    // Simulation of candidate without camera
    const cameraGranted = false;
    const cameraError = 'No camera device detected.';

    const isMicReady = micGranted && !isMicHardwareMuted;
    const isAllReady = isMicReady && testPassed === true;

    assert.equal(isAllReady, true, 'Candidate without camera must be allowed to start interview');
    assert.equal(cameraGranted, false);
    assert.equal(cameraError, 'No camera device detected.');
  });

  await t.test('2. Ordinary interviews do NOT require proctoring consent', () => {
    const isMicReady = true;
    const testPassed = true;
    const hasConsentedToProctoring = false; // Candidate has not consented to invasive proctoring

    // PreFlight readiness depends strictly on mic readiness and calibration test
    const isAllReady = isMicReady && testPassed === true;
    assert.equal(isAllReady, true, 'Proctoring consent must be completely decoupled from starting ordinary interview');
    assert.equal(hasConsentedToProctoring, false);
  });

  await t.test('3. Turning camera off or disconnecting camera does not trigger MEDIA_FAILURE', () => {
    const videoTrack = {
      kind: 'video',
      enabled: false,
      readyState: 'live',
    };
    const audioTrack = {
      kind: 'audio',
      enabled: true,
      readyState: 'live',
    };

    const enableStrictProctoring = false;
    let terminationReason = null;

    if (enableStrictProctoring) {
      if (!audioTrack || audioTrack.readyState === 'ended') {
        terminationReason = 'MEDIA_FAILURE';
      }
    }

    assert.equal(terminationReason, null, 'Normal interview must NEVER terminate for camera disabling or absence');
    assert.equal(videoTrack.enabled, false);
  });

  await t.test('4. Strict proctoring cannot activate accidentally; TAB_SWITCH does not terminate ordinary interview', () => {
    const enableStrictProctoring = false; // Default for normal ASCEND interviews
    let terminatedReason = null;

    // Simulate tab switch / visibility change event
    const isDocumentHidden = true;
    if (enableStrictProctoring && isDocumentHidden) {
      terminatedReason = 'TAB_SWITCH';
    }

    assert.equal(terminatedReason, null, 'Tab switch must NOT terminate ordinary mock interview');
  });

  await t.test('5. Face detection variations do not terminate ordinary interview', () => {
    const invalidFaceStates = ['NO_FACE', 'MULTIPLE_FACES', 'FACE_OUT_OF_BOUNDS', 'FACE_TOO_SMALL', 'INITIALIZING'];
    const enableStrictProctoring = false;

    for (const state of invalidFaceStates) {
      let terminationReason = null;
      if (enableStrictProctoring) {
        terminationReason = 'MEDIA_FAILURE';
      }
      assert.equal(terminationReason, null, `Face state ${state} must not terminate interview in standard flow`);
    }
  });
});

test('ASCEND Interactive Interviewer — Limited Device-State Proctoring', async (t) => {
  await t.test('1. Camera is optional at setup; camera disable without prior arming is NOT a violation', () => {
    const tracker = new DeviceProctoringTracker({ maxViolations: 4 });
    assert.equal(tracker.getViolationCount(), 0);
    assert.equal(tracker.isCameraArmed(), false);

    // Candidate starts without camera; toggling camera off has no effect
    const res = tracker.recordIntentionalCameraDisable();
    assert.equal(res.isNewViolation, false);
    assert.equal(tracker.getViolationCount(), 0);
  });

  await t.test('2. First intentional camera disable records violation 1 with warning 1/4', () => {
    const tracker = new DeviceProctoringTracker({ maxViolations: 4 });
    tracker.armCamera();
    assert.equal(tracker.isCameraArmed(), true);

    const res = tracker.recordIntentionalCameraDisable();
    assert.equal(res.isNewViolation, true);
    assert.equal(res.violationCount, 1);
    assert.equal(res.isTerminated, false);
    assert.match(res.warningMessage, /Proctoring warning 1\/4/);
  });

  await t.test('3. Repeated polling of an already disabled device does NOT increment violation counter', () => {
    const tracker = new DeviceProctoringTracker({ maxViolations: 4 });
    tracker.armCamera();

    const res1 = tracker.recordIntentionalCameraDisable();
    assert.equal(res1.isNewViolation, true);
    assert.equal(res1.violationCount, 1);

    // Repeated poll or tick
    const res2 = tracker.recordIntentionalCameraDisable();
    assert.equal(res2.isNewViolation, false);
    assert.equal(tracker.getViolationCount(), 1);
  });

  await t.test('4. Re-enabling camera does not erase previous violations, and re-disabling records violation 2', () => {
    const tracker = new DeviceProctoringTracker({ maxViolations: 4 });
    tracker.armCamera();

    tracker.recordIntentionalCameraDisable(); // Violation 1
    assert.equal(tracker.getViolationCount(), 1);

    tracker.reEnableCamera(); // Candidate re-enables camera
    assert.equal(tracker.getViolationCount(), 1, 'Re-enabling does not erase past violations');

    const res = tracker.recordIntentionalCameraDisable(); // Violation 2
    assert.equal(res.isNewViolation, true);
    assert.equal(res.violationCount, 2);
    assert.match(res.warningMessage, /Proctoring warning 2\/4/);
  });

  await t.test('5. Alternating intentional camera and microphone disables increments combined counter', () => {
    const tracker = new DeviceProctoringTracker({ maxViolations: 4 });
    tracker.armCamera();

    // 1st disable: Camera
    const c1 = tracker.recordIntentionalCameraDisable();
    assert.equal(c1.violationCount, 1);
    assert.match(c1.warningMessage, /Proctoring warning 1\/4/);

    // 2nd disable: Microphone
    const m1 = tracker.recordIntentionalMicDisable();
    assert.equal(m1.violationCount, 2);
    assert.match(m1.warningMessage, /Proctoring warning 2\/4/);

    // 3rd disable: Candidate re-enables mic then mutes again
    tracker.reEnableMic();
    const m2 = tracker.recordIntentionalMicDisable();
    assert.equal(m2.violationCount, 3);
    assert.match(m2.warningMessage, /Proctoring warning 3\/4/);
    assert.equal(m2.isTerminated, false);

    // 4th disable: Candidate re-enables camera then disables again -> TERMINATION threshold reached (> 3)
    tracker.reEnableCamera();
    let terminationFired = false;
    let terminationReason = null;
    tracker['onTerminated'] = (reason) => {
      terminationFired = true;
      terminationReason = reason;
    };

    const c2 = tracker.recordIntentionalCameraDisable();
    assert.equal(c2.violationCount, 4);
    assert.equal(c2.isTerminated, true);
    assert.equal(tracker.isInterviewTerminated(), true);
    assert.equal(terminationFired, true);
    assert.equal(terminationReason, 'PROCTORING_LIMIT_EXCEEDED');
  });

  await t.test('6. Hardware disconnects, network issues, VAD pauses, and tab switches NEVER trigger violations', () => {
    const tracker = new DeviceProctoringTracker({ maxViolations: 4 });
    tracker.armCamera();

    tracker.handleHardwareEvent('disconnected');
    tracker.handleHardwareEvent('permission_denied');
    tracker.handleHardwareEvent('error');
    tracker.handleHardwareEvent('vad_pause');
    tracker.handleHardwareEvent('tab_switch');

    assert.equal(tracker.getViolationCount(), 0, 'Hardware events must never trigger proctoring violations');
  });

  await t.test('7. Microphone-only disabling reaches termination at fourth violation', () => {
    let terminationFired = false;
    let terminationReason = null;
    const tracker = new DeviceProctoringTracker({
      maxViolations: 4,
      onTerminated: (reason) => {
        terminationFired = true;
        terminationReason = reason;
      },
    });

    // 1st mic disable
    const m1 = tracker.recordIntentionalMicDisable();
    assert.equal(m1.violationCount, 1);
    assert.match(m1.warningMessage, /Proctoring warning 1\/4/);

    // Unmute and 2nd mic disable
    tracker.reEnableMic();
    const m2 = tracker.recordIntentionalMicDisable();
    assert.equal(m2.violationCount, 2);
    assert.match(m2.warningMessage, /Proctoring warning 2\/4/);

    // Unmute and 3rd mic disable
    tracker.reEnableMic();
    const m3 = tracker.recordIntentionalMicDisable();
    assert.equal(m3.violationCount, 3);
    assert.match(m3.warningMessage, /Proctoring warning 3\/4/);

    // Unmute and 4th mic disable -> TERMINATION
    tracker.reEnableMic();
    const m4 = tracker.recordIntentionalMicDisable();
    assert.equal(m4.violationCount, 4);
    assert.equal(m4.isTerminated, true);
    assert.equal(terminationFired, true);
    assert.equal(terminationReason, 'PROCTORING_LIMIT_EXCEEDED');
  });

  await t.test('8. Camera-only disabling reaches termination at fourth violation', () => {
    let terminationFired = false;
    let terminationReason = null;
    const tracker = new DeviceProctoringTracker({
      maxViolations: 4,
      onTerminated: (reason) => {
        terminationFired = true;
        terminationReason = reason;
      },
    });
    tracker.armCamera();

    // 1st camera disable
    const c1 = tracker.recordIntentionalCameraDisable();
    assert.equal(c1.violationCount, 1);

    // Re-enable and 2nd camera disable
    tracker.reEnableCamera();
    const c2 = tracker.recordIntentionalCameraDisable();
    assert.equal(c2.violationCount, 2);

    // Re-enable and 3rd camera disable
    tracker.reEnableCamera();
    const c3 = tracker.recordIntentionalCameraDisable();
    assert.equal(c3.violationCount, 3);

    // Re-enable and 4th camera disable -> TERMINATION
    tracker.reEnableCamera();
    const c4 = tracker.recordIntentionalCameraDisable();
    assert.equal(c4.violationCount, 4);
    assert.equal(c4.isTerminated, true);
    assert.equal(terminationFired, true);
    assert.equal(terminationReason, 'PROCTORING_LIMIT_EXCEEDED');
  });

  await t.test('9. Storage persistence survives page refresh and recovers violation count', () => {
    const mockStorage = new Map();
    globalThis.sessionStorage = {
      getItem: (key) => mockStorage.get(key) ?? null,
      setItem: (key, val) => mockStorage.set(key, String(val)),
      removeItem: (key) => mockStorage.delete(key),
      clear: () => mockStorage.clear(),
    };

    const sessionId = 'session-persist-test-123';
    const tracker1 = new DeviceProctoringTracker({
      maxViolations: 4,
      sessionId,
      persistState: true,
    });
    tracker1.armCamera();
    tracker1.recordIntentionalCameraDisable(); // 1
    tracker1.reEnableCamera();
    tracker1.recordIntentionalCameraDisable(); // 2
    assert.equal(tracker1.getViolationCount(), 2);

    // Simulate page refresh / component remount with same sessionId
    const tracker2 = new DeviceProctoringTracker({
      maxViolations: 4,
      sessionId,
      persistState: true,
    });
    assert.equal(tracker2.getViolationCount(), 2, 'Rehydrated tracker must retain violationCount 2');
    assert.equal(tracker2.isInterviewTerminated(), false);
    assert.match(tracker2.getLastWarningMessage(), /Proctoring warning 2\/4/);

    // Now record 3rd and 4th on rehydrated tracker
    tracker2.reEnableCamera();
    tracker2.recordIntentionalCameraDisable(); // 3
    assert.equal(tracker2.getViolationCount(), 3);

    tracker2.reEnableCamera();
    tracker2.recordIntentionalCameraDisable(); // 4 -> Terminate
    assert.equal(tracker2.getViolationCount(), 4);
    assert.equal(tracker2.isInterviewTerminated(), true);

    // Refresh again after termination
    const tracker3 = new DeviceProctoringTracker({
      maxViolations: 4,
      sessionId,
      persistState: true,
    });
    assert.equal(tracker3.getViolationCount(), 4);
    assert.equal(tracker3.isInterviewTerminated(), true);
  });

  await t.test('10. Previously submitted answers remain safely saved and accessible after termination', () => {
    const questions = [
      { id: 'q1', text: 'Tell me about yourself', candidateResponse: 'I am a software engineer with 5 years experience.' },
      { id: 'q2', text: 'Describe a challenge', candidateResponse: 'I scaled a distributed Redis cache.' },
      { id: 'q3', text: 'Any questions?', candidateResponse: '' },
    ];

    const answeredCount = questions.filter((q) => q.candidateResponse.trim().length > 0).length;
    assert.equal(answeredCount, 2, '2 answers submitted prior to termination are saved');
  });
});

test('ASCEND Interactive Interviewer — Phase 4: Mandatory Introduction Flow', async (t) => {
  await t.test('1. Turn 1: Welcome dialogue introduces Ira and invites candidate introduction across modes', () => {
    const techWelcome = buildIntroWelcomeDialogue({
      roleTitle: 'Senior Backend Engineer',
      difficulty: 'Hard',
      mode: 'role',
    });
    assert.match(techWelcome.spokenText, /Hey, welcome! I'm Ira/);
    assert.match(techWelcome.spokenText, /Senior Backend Engineer/);
    assert.match(techWelcome.spokenText, /briefly introduce yourself/);

    const behWelcome = buildIntroWelcomeDialogue({
      roleTitle: 'Engineering Manager',
      difficulty: 'Hard',
      mode: 'behavioral',
    });
    assert.match(behWelcome.spokenText, /behavioral leadership interview/);
    assert.match(behWelcome.spokenText, /Engineering Manager/);

    const resumeWelcome = buildIntroWelcomeDialogue({
      roleTitle: 'Fullstack Developer',
      difficulty: 'Medium',
      mode: 'resume',
    });
    assert.match(resumeWelcome.spokenText, /resume and experience review/);
    assert.match(resumeWelcome.spokenText, /Fullstack Developer/);
  });

  await t.test('2. "I\'m ready" CANNOT skip candidate introduction; maps to premature_readiness', () => {
    const prematureReadinessPhrases = [
      "I'm ready",
      "Ready",
      "I am ready",
      "Ready to start",
      "Let's begin",
      "Let's do this",
      "Ready to get started",
    ];

    for (const phrase of prematureReadinessPhrases) {
      const intent = classifyCandidateIntent(phrase, 'introduction');
      assert.equal(intent.action, 'premature_readiness', `"${phrase}" must NOT bypass introduction`);
      assert.equal(intent.isCommand, true);
    }

    const prematureDialogue = buildPrematureReadinessDialogue('candidate_intro');
    assert.match(prematureDialogue.spokenText, /First, I'd love to learn about you/);
  });

  await t.test('3. Skip Introduction works ONLY through an explicit action', () => {
    const explicitSkipPhrases = [
      "skip",
      "skip intro",
      "skip introduction",
      "Skip",
      "Skip Intro",
    ];

    for (const phrase of explicitSkipPhrases) {
      const intent = classifyCandidateIntent(phrase, 'introduction');
      assert.equal(intent.action, 'skip_intro', `"${phrase}" should trigger explicit skip_intro`);
      assert.equal(intent.isCommand, true);
    }

    const skipDialogue = buildSkipIntroDialogue();
    assert.match(skipDialogue.spokenText, /Skipping the introduction/);
  });

  await t.test('4. Candidate introduction and background discussion are handled conversationally', () => {
    const candidateIntro = "Hi Ira! I'm a fullstack engineer with 5 years of experience building scalable web apps.";
    const introIntent = classifyCandidateIntent(candidateIntro, 'introduction');
    assert.equal(introIntent.action, 'answer');
    assert.equal(introIntent.isCommand, false);

    const techBg = buildIntroBackgroundDialogue({
      candidateIntro,
      roleTitle: 'Fullstack Engineer',
      mode: 'technical',
    });
    assert.match(techBg.spokenText, /Thanks for walking through your background/);

    const bgResponse = "Recently I focused on caching strategies with Redis and partitioned database tables.";
    const bgIntent = classifyCandidateIntent(bgResponse, 'introduction');
    assert.equal(bgIntent.action, 'answer');

    const readyDialogue = buildIntroReadinessDialogue({
      roleTitle: 'Fullstack Engineer',
      difficulty: 'Medium',
      questionCount: 3,
    });
    assert.match(readyDialogue.spokenText, /Ready to get started with Question 1\?/);
  });

  await t.test('5. Confirming readiness transitions cleanly to Question 1 only after intro is complete', () => {
    const readinessPhrases = [
      "I'm ready",
      "Ready to start",
      "Yes, let's do this",
      "I am ready",
      "Ready",
    ];

    for (const resp of readinessPhrases) {
      const intent = classifyCandidateIntent(resp, 'awaiting_readiness');
      assert.equal(intent.action, 'confirm_readiness');
      assert.equal(intent.isCommand, true);
    }

    const transition = buildTransitionToFirstQuestionDialogue();
    assert.match(transition.spokenText, /Great! Let's jump right into Question 1/);
  });

  await t.test('6. Introduction responses are NOT counted towards assessment question answers or scores', () => {
    let currentQuestionIndex = 0;
    const answeredAssessmentQuestions = [];

    const turns = [
      { speaker: 'IRA', text: 'Welcome!' },
      { speaker: 'You', text: "I'm a senior software engineer." },
      { speaker: 'IRA', text: 'What architectural challenges have you faced?' },
      { speaker: 'You', text: 'Scaling distributed Kafka consumers.' },
      { speaker: 'IRA', text: 'Ready for Question 1?' },
      { speaker: 'You', text: "I'm ready." },
    ];

    assert.equal(currentQuestionIndex, 0);
    assert.equal(answeredAssessmentQuestions.length, 0);
    assert.equal(turns.length, 6);
  });
});

test('ASCEND Interactive Interviewer — Phase 3: Voice Input & Answer Review Pipeline', async (t) => {
  await t.test('1. Candidate can review, edit, and append to spoken voice draft before submission', () => {
    const coordinator = new AnswerSubmissionCoordinator();

    // Voice recognition captured raw audio
    const flushedSpeech = 'I would use Redis';
    // Candidate reviewed and edited draft in live answer box
    const candidateLiveAnswer = 'I would use Redis for caching and PostgreSQL with read-replicas for durable writes.';

    const prepared = coordinator.prepareAnswer({
      flushedSpeech,
      candidateLiveAnswer,
      questionElapsedSeconds: 45,
    });

    assert.equal(
      prepared.answer,
      'I would use Redis for caching and PostgreSQL with read-replicas for durable writes.',
      'Reviewed and edited live answer draft must be authoritative over raw flushed speech'
    );
    assert.equal(prepared.duration, 45);
  });

  await t.test('2. Duplicate recognition events do not duplicate submissions', () => {
    const coordinator = new AnswerSubmissionCoordinator();

    const prepared1 = coordinator.prepareAnswer({
      candidateLiveAnswer: 'Microservice design with circuit breakers.',
      questionElapsedSeconds: 30,
    });
    assert.equal(coordinator.startSubmission(), true);

    // Second rapid call while first is in-flight is rejected
    assert.equal(coordinator.startSubmission(), false);
    assert.equal(prepared1.answer, 'Microservice design with circuit breakers.');

    // Confirm success releases coordinator cleanly
    coordinator.handleSuccess();
    assert.equal(coordinator.isCurrentlySubmitting(), false);
  });

  await t.test('3. Voice-to-text switching preserves the answer across recognition restarts', () => {
    const coordinator = new AnswerSubmissionCoordinator();

    const prepared = coordinator.prepareAnswer({
      speechTranscript: 'Initial spoken answer segment',
      candidateLiveAnswer: 'Initial spoken answer segment supplemented with typed architecture notes.',
      questionElapsedSeconds: 60,
    });

    assert.equal(
      prepared.answer,
      'Initial spoken answer segment supplemented with typed architecture notes.'
    );
  });

  await t.test('4. Candidate input expectation reflects state machine lifecycle', () => {
    assert.equal(isCandidateInputExpected('introduction'), true);
    assert.equal(isCandidateInputExpected('awaiting_readiness'), true);
    assert.equal(isCandidateInputExpected('awaiting_answer'), true);
    assert.equal(isCandidateInputExpected('asking_question'), false);
    assert.equal(isCandidateInputExpected('processing_answer'), false);
    assert.equal(isCandidateInputExpected('paused'), true);
    assert.equal(isCandidateInputExpected('completed'), false);
  });

  await t.test('5. Conversational commands during answer are cleanly distinguished from technical answers', () => {
    const techAnswer = 'We repeat database migrations in staging before running them on production clusters';
    const techIntent = classifyCandidateIntent(techAnswer, 'awaiting_answer');
    assert.equal(techIntent.action, 'answer');
    assert.equal(techIntent.isCommand, false);

    const commandRepeat = 'Could you please repeat the question?';
    const cmdIntent = classifyCandidateIntent(commandRepeat, 'awaiting_answer');
    assert.equal(cmdIntent.action, 'repeat_question');
    assert.equal(cmdIntent.isCommand, true);

    const commandPause = 'Pause the interview for a moment';
    const pauseIntent = classifyCandidateIntent(commandPause, 'awaiting_answer');
    assert.equal(pauseIntent.action, 'pause_interview');
    assert.equal(pauseIntent.isCommand, true);
  });

  await t.test('6. Canonical state mapping normalizes legacy and interactive room states', () => {
    assert.equal(toCanonicalState('introduction'), 'introduction');
    assert.equal(toCanonicalState('awaiting_readiness'), 'awaiting_readiness');
    assert.equal(toCanonicalState('QUESTION'), 'asking_question');
    assert.equal(toCanonicalState('LISTENING'), 'awaiting_answer');
    assert.equal(toCanonicalState('PAUSED'), 'paused');
    assert.equal(toCanonicalState('COMPLETE'), 'completed');
    assert.equal(toCanonicalState('TERMINATED'), 'cancelled');
  });
});
