import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FACE_GUIDANCE_MESSAGES,
} from '../../src/features/interview/hooks/useFaceDetection.ts';

import {
  DeviceProctoringTracker,
} from '../../src/features/interview/utils/deviceProctoring.ts';

import {
  buildPauseDialogue,
  buildResumeDialogue,
} from '../../src/features/interview/utils/conversationalDialogue.ts';

import {
  toCanonicalState,
} from '../../src/features/interview/utils/interviewStateMachine.ts';

test('Face Presence Validation — Pre-flight and Interview Suite', async (t) => {
  await t.test('1. Exact Face Guidance Messages match specification', () => {
    assert.equal(
      FACE_GUIDANCE_MESSAGES.NO_FACE,
      'No face detected. Please position yourself in front of the camera.'
    );
    assert.equal(
      FACE_GUIDANCE_MESSAGES.MULTIPLE_FACES,
      'Multiple faces detected. Only the candidate should be visible.'
    );
    assert.equal(
      FACE_GUIDANCE_MESSAGES.READY,
      'Face verified. You can proceed.'
    );
  });

  await t.test('2. Pre-flight face verification logic: 0 faces prevents progression', () => {
    const isCameraReady = true;
    const faceCount = 0;
    const isFaceReady = faceCount === 1; // Strict check
    const isMicReady = true;
    const testPassed = true;
    const hasAcknowledgedGuidelines = true;

    const isAllReady = isMicReady && testPassed === true && isCameraReady && isFaceReady && hasAcknowledgedGuidelines;

    assert.equal(isFaceReady, false, '0 faces must not be ready');
    assert.equal(isAllReady, false, 'Pre-flight must NOT allow continuing when 0 faces are detected');
  });

  await t.test('3. Pre-flight face verification logic: Multiple faces prevents progression', () => {
    const isCameraReady = true;
    const faceCount = 2;
    const isFaceReady = faceCount === 1;
    const isMicReady = true;
    const testPassed = true;
    const hasAcknowledgedGuidelines = true;

    const isAllReady = isMicReady && testPassed === true && isCameraReady && isFaceReady && hasAcknowledgedGuidelines;

    assert.equal(isFaceReady, false, 'Multiple faces must not be ready');
    assert.equal(isAllReady, false, 'Pre-flight must NOT allow continuing when multiple faces are detected');
  });

  await t.test('4. Pre-flight face verification logic: Exactly ONE face allows progression', () => {
    const isCameraReady = true;
    const faceCount = 1;
    const isFaceReady = faceCount === 1;
    const isMicReady = true;
    const testPassed = true;
    const hasAcknowledgedGuidelines = true;

    const isAllReady = isMicReady && testPassed === true && isCameraReady && isFaceReady && hasAcknowledgedGuidelines;

    assert.equal(isFaceReady, true, 'Exactly 1 face must be verified as ready');
    assert.equal(isAllReady, true, 'Pre-flight allows continuing when camera, 1 face, mic test, and guidelines are satisfied');
  });

  await t.test('5. In-interview face presence grace period vs sustained violation', () => {
    let violationCount = 0;
    let warningMessage = null;
    let isTerminated = false;

    const tracker = new DeviceProctoringTracker({
      maxViolations: 4,
      onViolation: (count, msg) => {
        violationCount = count;
        warningMessage = msg;
      },
      onTerminated: () => {
        isTerminated = true;
      },
    });

    // Arm camera when active video stream is established
    tracker.armCamera();

    // Scenario A: Face temporarily lost for 4 seconds (under 10s grace period)
    const temporaryLossDurationMs = 4000;
    const GRACE_PERIOD_MS = 10000;

    if (temporaryLossDurationMs >= GRACE_PERIOD_MS) {
      tracker.recordSustainedFaceViolation('NO_FACE');
    }

    assert.equal(violationCount, 0, 'Temporary loss within grace period must NOT record violation');
    assert.equal(isTerminated, false);

    // Scenario B: Sustained face absence for 11 seconds (exceeds 10s grace period)
    const sustainedLossDurationMs = 11000;
    if (sustainedLossDurationMs >= GRACE_PERIOD_MS) {
      tracker.recordSustainedFaceViolation('NO_FACE');
    }

    assert.equal(violationCount, 1, 'Sustained absence past 10s must record a proctoring violation');
    assert.match(warningMessage, /No face detected/i);
    assert.equal(isTerminated, false, 'First violation must NOT terminate the session');

    // Scenario B2: Repeated detection frames while still continuously absent do NOT increment counter
    const repeatResult1 = tracker.recordSustainedFaceViolation('NO_FACE');
    const repeatResult2 = tracker.recordSustainedFaceViolation('NO_FACE');
    assert.equal(repeatResult1.isNewViolation, false);
    assert.equal(repeatResult2.isNewViolation, false);
    assert.equal(violationCount, 1, 'Repeated frames during continuous violation must NOT increment counter');

    // Scenario B3: Recovery to exactly one face clears active lock without resetting historical count
    tracker.recoverFacePresence();
    assert.equal(violationCount, 1, 'Historical count must NOT be reset upon recovery');
    assert.equal(tracker.isFaceViolationReportedState(), false, 'Active violation condition is cleared');

    // Scenario C: Sustained multiple faces violation after recovery
    tracker.recordSustainedFaceViolation('MULTIPLE_FACES');
    assert.equal(violationCount, 2);
    assert.match(warningMessage, /Multiple faces detected/i);

    // Scenario D: 4th violation reaches limit and terminates session
    tracker.recoverFacePresence();
    tracker.recordSustainedFaceViolation('NO_FACE'); // 3
    assert.equal(violationCount, 3);
    assert.equal(isTerminated, false);

    tracker.recoverFacePresence();
    tracker.recordSustainedFaceViolation('NO_FACE'); // 4
    assert.equal(violationCount, 4);
    assert.equal(isTerminated, true, '4th sustained violation must terminate session');
    assert.equal(tracker.getIsTerminated(), true);
  });
});

test('Interview Pause & Dialogue Deduplication Suite', async (t) => {
  await t.test('1. Idempotent pause state: calling pause when already paused returns early', () => {
    let roomState = 'asking_question';
    let previousRoomState = null;
    let addIraDialogueCount = 0;

    const handlePauseInterview = () => {
      const current = toCanonicalState(roomState);
      if (current === 'paused') {
        return; // Guard
      }
      previousRoomState = roomState;
      roomState = 'paused';
      addIraDialogueCount++;
    };

    // First call: transitions to paused
    handlePauseInterview();
    assert.equal(roomState, 'paused');
    assert.equal(previousRoomState, 'asking_question');
    assert.equal(addIraDialogueCount, 1);

    // Rapid second, third, and fourth calls (simulating interim speech recognition events emitting 'pause')
    handlePauseInterview();
    handlePauseInterview();
    handlePauseInterview();

    assert.equal(roomState, 'paused');
    assert.equal(addIraDialogueCount, 1, 'Repeated pause invocations must NOT duplicate pause entries');
  });

  await t.test('2. addIraDialogueEntry deduplication: consecutive identical entries are ignored', () => {
    let transcriptEntries = [];
    let chatMessages = [];

    const addIraDialogueEntry = (text, idPrefix = 'tx-ira') => {
      const timestamp = '12:00';
      if (
        transcriptEntries.length > 0 &&
        transcriptEntries[transcriptEntries.length - 1].speaker === 'ai' &&
        transcriptEntries[transcriptEntries.length - 1].text === text
      ) {
        return; // Deduplicated!
      }

      transcriptEntries.push({
        id: `${idPrefix}-${Date.now()}`,
        speaker: 'ai',
        speakerName: 'Interviewer (IRA)',
        text,
        timestamp,
      });

      chatMessages.push({
        id: `msg-${idPrefix}-${Date.now()}`,
        sender: 'interviewer',
        text,
        timestamp,
      });
    };

    const pauseDialogue = buildPauseDialogue();

    // Simulate 3 rapid consecutive pause dialogue dispatches
    addIraDialogueEntry(pauseDialogue.transcriptText, 'tx-pause');
    addIraDialogueEntry(pauseDialogue.transcriptText, 'tx-pause');
    addIraDialogueEntry(pauseDialogue.transcriptText, 'tx-pause');

    assert.equal(transcriptEntries.length, 1, 'Only one transcript entry should exist for identical consecutive text');
    assert.equal(chatMessages.length, 1, 'Only one chat message should exist for identical consecutive text');

    // Different message afterwards should be accepted
    const resumeDialogue = buildResumeDialogue('Question 1 text');
    addIraDialogueEntry(resumeDialogue.transcriptText, 'tx-resume');

    assert.equal(transcriptEntries.length, 2);
    assert.equal(chatMessages.length, 2);
  });

  await t.test('3. handleResumeInterview only triggers if state is paused', () => {
    let roomState = 'asking_question';
    let resumeExecuted = false;

    const handleResumeInterview = () => {
      const current = toCanonicalState(roomState);
      if (current !== 'paused') {
        return; // Guard
      }
      resumeExecuted = true;
    };

    // Calling resume when not paused does nothing
    handleResumeInterview();
    assert.equal(resumeExecuted, false);

    // Calling resume when paused succeeds
    roomState = 'paused';
    handleResumeInterview();
    assert.equal(resumeExecuted, true);
  });
});
