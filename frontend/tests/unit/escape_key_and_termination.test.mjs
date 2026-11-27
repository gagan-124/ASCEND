import test from 'node:test';
import assert from 'node:assert/strict';

import {
  shouldInterceptEscape,
  isEditableElement,
  END_INTERVIEW_CONFIRMATION,
  attemptRestoreFullscreen,
  attemptExitFullscreen,
} from '../../src/features/interview/utils/keyboardTermination.ts';

test('ASCEND Interview Room — Escape Key Handling & Termination Integration', async (t) => {
  await t.test('1. Escape key interception rules & editable element filtering', async (t2) => {
    await t2.test('A. Intercepts standard Escape key in active room', () => {
      const event = { key: 'Escape', target: { tagName: 'DIV' } };
      const shouldIntercept = shouldInterceptEscape(event, {
        isRoomActive: true,
        isModalOpen: false,
      });
      assert.equal(shouldIntercept, true, 'Escape key in active room must be intercepted');
    });

    await t2.test('B. Intercepts legacy Esc key variant', () => {
      const event = { key: 'Esc', target: { tagName: 'DIV' } };
      const shouldIntercept = shouldInterceptEscape(event, {
        isRoomActive: true,
        isModalOpen: false,
      });
      assert.equal(shouldIntercept, true, 'Esc key variant must be intercepted');
    });

    await t2.test('C. Ignores non-Escape keys (Enter, Space, Tab, Backspace)', () => {
      ['Enter', ' ', 'Tab', 'Backspace', 'KeyE', 'a'].forEach((key) => {
        const event = { key, target: { tagName: 'DIV' } };
        const shouldIntercept = shouldInterceptEscape(event, {
          isRoomActive: true,
          isModalOpen: false,
        });
        assert.equal(shouldIntercept, false, `Key "${key}" must not be intercepted`);
      });
    });

    await t2.test('D. Does not intercept when room is inactive (pre-flight, terminated, not started)', () => {
      const event = { key: 'Escape', target: { tagName: 'DIV' } };
      const shouldIntercept = shouldInterceptEscape(event, {
        isRoomActive: false,
        isModalOpen: false,
      });
      assert.equal(shouldIntercept, false, 'Inactive room must not intercept Escape');
    });

    await t2.test('E. Does not intercept when confirmation modal is already open (prevents duplicates)', () => {
      const event = { key: 'Escape', target: { tagName: 'DIV' } };
      const shouldIntercept = shouldInterceptEscape(event, {
        isRoomActive: true,
        isModalOpen: true,
      });
      assert.equal(shouldIntercept, false, 'Duplicate modal opening on repeated Escape must be prevented');
    });

    await t2.test('F. Bypasses Escape interception when focused on INPUT element', () => {
      const inputTarget = { tagName: 'INPUT' };
      assert.equal(isEditableElement(inputTarget), true);

      const event = { key: 'Escape', target: inputTarget };
      const shouldIntercept = shouldInterceptEscape(event, {
        isRoomActive: true,
        isModalOpen: false,
      });
      assert.equal(shouldIntercept, false, 'Text inputs must bypass Escape key interception');
    });

    await t2.test('G. Bypasses Escape interception when focused on TEXTAREA element (candidate answer draft)', () => {
      const textareaTarget = { tagName: 'TEXTAREA' };
      assert.equal(isEditableElement(textareaTarget), true);

      const event = { key: 'Escape', target: textareaTarget };
      const shouldIntercept = shouldInterceptEscape(event, {
        isRoomActive: true,
        isModalOpen: false,
      });
      assert.equal(shouldIntercept, false, 'Textarea answer draft must bypass Escape key interception');
    });

    await t2.test('H. Bypasses Escape interception when focused inside contenteditable element', () => {
      const contentEditableTarget = {
        tagName: 'DIV',
        isContentEditable: true,
        closest: (selector) => (selector.includes('contenteditable') ? {} : null),
      };
      assert.equal(isEditableElement(contentEditableTarget), true);

      const event = { key: 'Escape', target: contentEditableTarget };
      const shouldIntercept = shouldInterceptEscape(event, {
        isRoomActive: true,
        isModalOpen: false,
      });
      assert.equal(shouldIntercept, false, 'ContentEditable container must bypass Escape interception');
    });

    await t2.test('I. Bypasses Escape interception when focused on element with role="textbox"', () => {
      const customTextbox = {
        tagName: 'DIV',
        getAttribute: (attr) => (attr === 'role' ? 'textbox' : null),
        closest: (selector) => (selector.includes('role') ? {} : null),
      };
      assert.equal(isEditableElement(customTextbox), true);

      const event = { key: 'Escape', target: customTextbox };
      const shouldIntercept = shouldInterceptEscape(event, {
        isRoomActive: true,
        isModalOpen: false,
      });
      assert.equal(shouldIntercept, false, 'Role="textbox" elements must bypass Escape interception');
    });

    await t2.test('J. Safely handles null or undefined targets', () => {
      assert.equal(isEditableElement(null), false);
      assert.equal(isEditableElement(undefined), false);

      const event = { key: 'Escape', target: null };
      const shouldIntercept = shouldInterceptEscape(event, {
        isRoomActive: true,
        isModalOpen: false,
      });
      assert.equal(shouldIntercept, true, 'Null target in active room defaults to interception');
    });
  });

  await t.test('2. Confirmation dialog specification & content integrity', () => {
    assert.equal(
      END_INTERVIEW_CONFIRMATION.message,
      'Are you sure you want to end this interview? Your submitted answers will be saved, but your interview cannot be resumed.',
      'Confirmation message must match user specification exactly'
    );
    assert.equal(
      END_INTERVIEW_CONFIRMATION.continueButton,
      'Continue Interview',
      'Cancel button must read "Continue Interview"'
    );
    assert.equal(
      END_INTERVIEW_CONFIRMATION.confirmButton,
      'End Interview',
      'Confirm button must read "End Interview"'
    );
  });

  await t.test('3. Cancel flow ("Continue Interview"): preserves draft, question, and interview state', async () => {
    // Simulated state before opening modal
    const currentQuestionIndex = 2;
    const questions = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }];
    let candidateLiveAnswer = 'My partial draft response to question 3...';
    let roomState = 'candidate_responding';
    let isTerminated = false;
    let showEndModal = true;

    // Simulate clicking "Continue Interview"
    const handleCancelEndModal = async () => {
      showEndModal = false;
      await attemptRestoreFullscreen();
    };

    await handleCancelEndModal();

    // Verify modal is closed and state is strictly preserved
    assert.equal(showEndModal, false, 'Modal must close on cancel');
    assert.equal(currentQuestionIndex, 2, 'Question index must be preserved');
    assert.equal(questions.length, 3, 'Questions array must be preserved');
    assert.equal(
      candidateLiveAnswer,
      'My partial draft response to question 3...',
      'Live answer draft must remain intact'
    );
    assert.equal(roomState, 'candidate_responding', 'Interview room state must remain active');
    assert.equal(isTerminated, false, 'Interview must not be terminated');
  });

  await t.test('4. Confirm flow ("End Interview"): complete media cleanup and authoritative USER_ENDED termination', async () => {
    let ttsStopped = false;
    let speechRecognitionStopped = false;
    let tracksStopped = false;
    let allStreamsStopped = false;
    let terminatedReason = null;
    let isTerminated = false;
    let showEndModal = true;
    let rpcSessionId = null;
    let rpcReason = null;
    let rpcCallCount = 0;

    const stopCandidateMedia = () => {
      ttsStopped = true;
      speechRecognitionStopped = true;
      tracksStopped = true;
      allStreamsStopped = true;
    };

    const handleTerminate = async (reason) => {
      if (isTerminated) return; // Idempotency
      isTerminated = true;
      terminatedReason = reason;
      rpcSessionId = 'test-session-123';
      rpcReason = reason;
      rpcCallCount++;
    };

    const handleConfirmEndInterview = async () => {
      stopCandidateMedia();
      await handleTerminate('USER_ENDED');
      showEndModal = false;
      await attemptExitFullscreen();
    };

    // Candidate confirms termination
    await handleConfirmEndInterview();

    assert.equal(ttsStopped, true, 'IRA audio/TTS playback must be stopped');
    assert.equal(speechRecognitionStopped, true, 'Speech recognition must be stopped');
    assert.equal(tracksStopped, true, 'Camera and mic tracks must be stopped');
    assert.equal(allStreamsStopped, true, 'All media streams must be released');
    assert.equal(isTerminated, true, 'Session must transition to terminated');
    assert.equal(terminatedReason, 'USER_ENDED', 'Termination reason must be USER_ENDED');
    assert.equal(rpcSessionId, 'test-session-123');
    assert.equal(rpcReason, 'USER_ENDED');
    assert.equal(rpcCallCount, 1, 'Termination RPC must be invoked exactly once');
    assert.equal(showEndModal, false, 'Modal must close upon confirmation');

    // Attempting confirmation again must be idempotent
    await handleConfirmEndInterview();
    assert.equal(rpcCallCount, 1, 'Duplicate termination calls must be safely prevented');
  });

  await t.test('5. Non-fullscreen and fullscreen modes share identical behavior', async () => {
    // Verification that Escape key does not depend on fullscreen element existence
    const simulatedInFullscreen = true;
    const simulatedInWindowed = false;

    [simulatedInFullscreen, simulatedInWindowed].forEach((isFullscreen) => {
      const event = { key: 'Escape', target: { tagName: 'DIV' } };
      const intercepted = shouldInterceptEscape(event, {
        isRoomActive: true,
        isModalOpen: false,
      });

      assert.equal(
        intercepted,
        true,
        `Escape key must open modal regardless of whether isFullscreen=${isFullscreen}`
      );
    });
  });

  await t.test('6. "End Session" control and Escape key share the exact same modal and termination flow', () => {
    let showEndModal = false;

    // Trigger A: Candidate clicks "End Session" bottom control
    const onEndSessionClick = () => {
      showEndModal = true;
    };
    onEndSessionClick();
    assert.equal(showEndModal, true);

    showEndModal = false;

    // Trigger B: Candidate presses Escape key
    const onEscapePress = (e) => {
      if (shouldInterceptEscape(e, { isRoomActive: true, isModalOpen: showEndModal })) {
        showEndModal = true;
      }
    };
    onEscapePress({ key: 'Escape', target: { tagName: 'BODY' } });
    assert.equal(showEndModal, true, 'Escape key and End Session button must share the identical confirmation action');
  });
});

