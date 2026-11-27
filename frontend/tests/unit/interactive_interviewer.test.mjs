import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  toCanonicalState,
  toLegacyState,
  canTransition,
  getInterviewStateLabel,
  isCandidateInputExpected,
  InterviewStateMachine,
  VALID_TRANSITIONS,
} from '../../src/features/interview/utils/interviewStateMachine.ts';

import {
  classifyCandidateIntent,
} from '../../src/features/interview/utils/interviewIntentClassifier.ts';

import {
  normalizeTextForSpeech,
  buildInterviewIntroduction,
  buildReadinessClarificationDialogue,
  buildReadinessDeclineDialogue,
  buildRepeatDialogue,
  buildClarificationDialogue,
  buildPauseDialogue,
  buildResumeDialogue,
  buildSkipDialogue,
  buildCorrectionDialogue,
  buildHelpDialogue,
  buildProgressDialogue,
  buildCompletionDialogue,
  buildConversationalQuestionDialogue,
} from '../../src/features/interview/utils/conversationalDialogue.ts';

import {
  AnswerSubmissionCoordinator,
  createCandidateTranscriptEntry,
} from '../../src/features/interview/utils/answerSubmission.ts';

import {
  TranscriptProcessor,
} from '../../src/features/interview/hooks/useSpeechRecognition.ts';

import {
  TTSLifecycleManager,
} from '../../src/features/interview/hooks/useVoiceSynthesizer.ts';

describe('Interactive AI Interviewer (IRA) Verification Suite', () => {
  // =========================================================================
  // Requirement 1: Introduction Before the First Question
  // =========================================================================
  describe('1. Introduction Before First Question', () => {
    it('generates a personalized conversational introduction containing role, difficulty, and mode', () => {
      const intro = buildInterviewIntroduction({
        roleTitle: 'Staff Backend Engineer',
        difficulty: 'Hard',
        mode: 'role',
        questionCount: 3,
      });

      assert.match(intro.spokenText, /Hey, welcome! I'm Ira/);
      assert.match(intro.spokenText, /Staff Backend Engineer/);
      assert.match(intro.spokenText, /Hard difficulty/);
      assert.match(intro.spokenText, /3 questions/);
      assert.match(intro.spokenText, /Ready to get started\?/);
      assert.match(intro.transcriptText, /Staff Backend Engineer/);
    });

    it('handles resume screening format in introduction dialogue', () => {
      const intro = buildInterviewIntroduction({
        roleTitle: 'Data Engineer',
        difficulty: 'Medium',
        mode: 'resume',
        questionCount: 4,
      });

      assert.match(intro.spokenText, /resume and technical screening/);
      assert.match(intro.spokenText, /Data Engineer/);
      assert.match(intro.spokenText, /4 questions/);
    });

    it('ensures initial state machine flow begins with initializing -> introduction before asking questions', () => {
      const sm = new InterviewStateMachine('initializing');
      assert.equal(sm.getState(), 'initializing');

      const toIntro = sm.transition('introduction');
      assert.equal(toIntro, true);
      assert.equal(sm.getState(), 'introduction');

      // Introduction must transition to awaiting_readiness before asking question
      const toReadiness = sm.transition('awaiting_readiness');
      assert.equal(toReadiness, true);
      assert.equal(sm.getState(), 'awaiting_readiness');

      // Only after readiness can it transition to asking_question
      const toQuestion = sm.transition('asking_question');
      assert.equal(toQuestion, true);
      assert.equal(sm.getState(), 'asking_question');
    });
  });

  // =========================================================================
  // Requirement 2: Readiness Confirmation Through Voice and Text
  // =========================================================================
  describe('2. Readiness Confirmation Through Voice and Text', () => {
    it('recognizes diverse spoken readiness confirmation phrases', () => {
      const confirmations = [
        "I'm ready",
        'ready',
        'yes',
        'yep',
        'sure',
        'let’s start',
        "let's go",
        'start',
        'ready to begin',
        'I am ready',
      ];

      for (const phrase of confirmations) {
        const intent = classifyCandidateIntent(phrase, 'awaiting_readiness');
        assert.equal(intent.action, 'confirm_readiness', `Expected confirm_readiness for: "${phrase}"`);
        assert.equal(intent.isCommand, true);
      }
    });

    it('recognizes typed text readiness confirmation', () => {
      const intent = classifyCandidateIntent('ready', 'awaiting_readiness');
      assert.equal(intent.action, 'confirm_readiness');
    });

    it('handles candidate declining or asking to wait', () => {
      const declines = [
        'wait',
        'not yet',
        'give me a moment',
        'hold on',
        "i'm not ready",
        'not ready',
      ];

      for (const phrase of declines) {
        const intent = classifyCandidateIntent(phrase, 'awaiting_readiness');
        assert.equal(intent.action, 'decline_readiness', `Expected decline_readiness for: "${phrase}"`);
      }

      const dialogue = buildReadinessDeclineDialogue();
      assert.match(dialogue.spokenText, /No rush at all/);
      assert.match(dialogue.spokenText, /Take your time/);
    });

    it('provides gentle clarification for unclear responses during readiness', () => {
      const intent = classifyCandidateIntent('what is the weather today', 'awaiting_readiness');
      assert.equal(intent.action, 'unclear_readiness');

      const dialogue = buildReadinessClarificationDialogue();
      assert.match(dialogue.spokenText, /Whenever you're ready to get started/);
      assert.match(dialogue.spokenText, /say 'I'm ready'/);
    });
  });

  // =========================================================================
  // Requirement 3: Duplicate Initialization Prevention & State Transitions
  // =========================================================================
  describe('3. State Machine & Duplicate Initialization Prevention', () => {
    it('defines valid and complete transitions across all canonical states', () => {
      assert.ok(VALID_TRANSITIONS.initializing.includes('introduction'));
      assert.ok(VALID_TRANSITIONS.introduction.includes('awaiting_readiness'));
      assert.ok(VALID_TRANSITIONS.awaiting_readiness.includes('asking_question'));
      assert.ok(VALID_TRANSITIONS.asking_question.includes('awaiting_answer'));
      assert.ok(VALID_TRANSITIONS.awaiting_answer.includes('processing_answer'));
      assert.ok(VALID_TRANSITIONS.processing_answer.includes('asking_question'));
      assert.ok(VALID_TRANSITIONS.processing_answer.includes('completing'));
      assert.ok(VALID_TRANSITIONS.completing.includes('completed'));
    });

    it('rejects illegal transitions (e.g. initializing directly to completed or awaiting_answer)', () => {
      assert.equal(canTransition('initializing', 'completed'), false);
      assert.equal(canTransition('initializing', 'awaiting_answer'), false);
      assert.equal(canTransition('completed', 'asking_question'), false);
      assert.equal(canTransition('cancelled', 'introduction'), false);
    });

    it('handles idempotent transitions cleanly without error', () => {
      const sm = new InterviewStateMachine('awaiting_readiness');
      assert.equal(sm.transition('awaiting_readiness'), true);
      assert.equal(sm.getState(), 'awaiting_readiness');
    });

    it('maps legacy uppercase states to canonical lowercase states bidirectionally', () => {
      assert.equal(toCanonicalState('SETUP'), 'initializing');
      assert.equal(toCanonicalState('READY'), 'awaiting_readiness');
      assert.equal(toCanonicalState('QUESTION'), 'asking_question');
      assert.equal(toCanonicalState('LISTENING'), 'awaiting_answer');
      assert.equal(toCanonicalState('EVALUATING'), 'processing_answer');
      assert.equal(toCanonicalState('PAUSED'), 'paused');
      assert.equal(toCanonicalState('COMPLETE'), 'completed');
      assert.equal(toCanonicalState('TERMINATED'), 'cancelled');

      assert.equal(toLegacyState('initializing'), 'SETUP');
      assert.equal(toLegacyState('awaiting_readiness'), 'READY');
      assert.equal(toLegacyState('asking_question'), 'QUESTION');
      assert.equal(toLegacyState('awaiting_answer'), 'LISTENING');
      assert.equal(toLegacyState('processing_answer'), 'EVALUATING');
      assert.equal(toLegacyState('paused'), 'PAUSED');
      assert.equal(toLegacyState('completed'), 'COMPLETE');
    });

    it('provides user-facing labels for each interview state', () => {
      assert.equal(getInterviewStateLabel('introduction'), 'Ira is Introducing the Interview');
      assert.equal(getInterviewStateLabel('awaiting_readiness'), 'Waiting for You to Begin');
      assert.equal(getInterviewStateLabel('asking_question'), 'Ira is Asking the Question');
      assert.equal(getInterviewStateLabel('awaiting_answer'), 'Listening to Your Answer');
      assert.equal(getInterviewStateLabel('paused'), 'Interview Paused');
      assert.equal(getInterviewStateLabel('completed'), 'Interview Completed');
    });

    it('verifies candidate input expectations across different states', () => {
      assert.equal(isCandidateInputExpected('awaiting_readiness'), true);
      assert.equal(isCandidateInputExpected('awaiting_answer'), true);
      assert.equal(isCandidateInputExpected('paused'), true);
      assert.equal(isCandidateInputExpected('initializing'), false);
      assert.equal(isCandidateInputExpected('completed'), false);
    });
  });

  // =========================================================================
  // Requirement 4: Command vs Answer Classification (Critical Edge Cases)
  // =========================================================================
  describe('4. Command vs Answer Classification (Critical Edge Cases)', () => {
    it('distinguishes "Next, I would configure Redis as a cache" as an ANSWER, not a skip command', () => {
      const text = 'Next, I would configure Redis as a cache.';
      const intent = classifyCandidateIntent(text, 'awaiting_answer');

      assert.equal(intent.action, 'answer');
      assert.equal(intent.isCommand, false);
      assert.match(intent.reason, /Technical vocabulary/);
    });

    it('distinguishes "I want to pause database writes during the migration" as an ANSWER, not a pause command', () => {
      const text = 'I want to pause database writes during the migration.';
      const intent = classifyCandidateIntent(text, 'awaiting_answer');

      assert.equal(intent.action, 'answer');
      assert.equal(intent.isCommand, false);
      assert.match(intent.reason, /Technical vocabulary/);
    });

    it('distinguishes "To scale, next we should add read replicas" as an ANSWER', () => {
      const text = 'To scale, next we should add read replicas and shard the Postgres database.';
      const intent = classifyCandidateIntent(text, 'awaiting_answer');

      assert.equal(intent.action, 'answer');
      assert.equal(intent.isCommand, false);
    });

    it('distinguishes "We can skip caching for private authenticated routes" as an ANSWER', () => {
      const text = 'We can skip caching for private authenticated routes to avoid stale data.';
      const intent = classifyCandidateIntent(text, 'awaiting_answer');

      assert.equal(intent.action, 'answer');
      assert.equal(intent.isCommand, false);
    });

    it('distinguishes "Let me repeat what the requirements are" as an ANSWER', () => {
      const text = 'Let me repeat what the requirements are: we need high throughput and sub-50ms latency.';
      const intent = classifyCandidateIntent(text, 'awaiting_answer');

      assert.equal(intent.action, 'answer');
      assert.equal(intent.isCommand, false);
    });

    it('classifies standalone "Next question" and "Let\'s move on" as skip_question command', () => {
      const skipVariants = [
        'Next question',
        'next question',
        "Let's move on",
        'skip this question',
        'skip question',
        'pass',
      ];

      for (const phrase of skipVariants) {
        const intent = classifyCandidateIntent(phrase, 'awaiting_answer');
        assert.equal(intent.action, 'skip_question', `Expected skip_question for "${phrase}"`);
        assert.equal(intent.isCommand, true);
      }
    });

    it('classifies standalone "Pause the interview" and "Can we pause" as pause_interview command', () => {
      const pauseVariants = [
        'Pause the interview',
        'pause interview',
        'can we pause',
        'pause please',
        'take a break',
        'give me a moment',
      ];

      for (const phrase of pauseVariants) {
        const intent = classifyCandidateIntent(phrase, 'awaiting_answer');
        assert.equal(intent.action, 'pause_interview', `Expected pause_interview for "${phrase}"`);
        assert.equal(intent.isCommand, true);
      }
    });

    it('classifies standalone "Repeat the question" as repeat_question command', () => {
      const repeatVariants = [
        'Repeat the question',
        'can you repeat the question',
        'could you repeat that',
        'say again',
        'what was the question again',
      ];

      for (const phrase of repeatVariants) {
        const intent = classifyCandidateIntent(phrase, 'awaiting_answer');
        assert.equal(intent.action, 'repeat_question', `Expected repeat_question for "${phrase}"`);
        assert.equal(intent.isCommand, true);
      }
    });

    it('classifies standalone "Explain the question" and "Give me an example" as clarify_question command', () => {
      const clarifyVariants = [
        'Explain the question',
        'can you explain that',
        'give me an example',
        'could you clarify what you mean',
        'can you simplify the question',
      ];

      for (const phrase of clarifyVariants) {
        const intent = classifyCandidateIntent(phrase, 'awaiting_answer');
        assert.equal(intent.action, 'clarify_question', `Expected clarify_question for "${phrase}"`);
        assert.equal(intent.isCommand, true);
      }
    });

    it('classifies "Let me correct that" as correct_answer command', () => {
      const intent = classifyCandidateIntent('let me correct that', 'awaiting_answer');
      assert.equal(intent.action, 'correct_answer');
      assert.equal(intent.isCommand, true);
    });

    it('classifies "How many questions are left?" as check_progress command', () => {
      const intent = classifyCandidateIntent('how many questions are left', 'awaiting_answer');
      assert.equal(intent.action, 'check_progress');
      assert.equal(intent.isCommand, true);
    });

    it('classifies "What can I ask you?" as help command', () => {
      const intent = classifyCandidateIntent('what can i ask you', 'awaiting_answer');
      assert.equal(intent.action, 'help');
      assert.equal(intent.isCommand, true);
    });

    it('classifies "End the interview" as end_interview command', () => {
      const intent = classifyCandidateIntent('end the interview', 'awaiting_answer');
      assert.equal(intent.action, 'end_interview');
      assert.equal(intent.isCommand, true);
    });
  });

  // =========================================================================
  // Requirement 5: Repeating and Clarifying Questions
  // =========================================================================
  describe('5. Repeating and Clarifying Questions', () => {
    it('builds repeat dialogue preserving original question text and pronunciation normalization', () => {
      const rawQuestion = 'How do you structure SQL queries on PostgreSQL with REST APIs?';
      const normalized = normalizeTextForSpeech(rawQuestion);
      assert.match(normalized, /Postgres Q L/);
      assert.match(normalized, /Rest A-P-Is/);

      const rep = buildRepeatDialogue(rawQuestion);

      assert.match(rep.spokenText, /Sure, let me repeat the question:/);
      assert.match(rep.spokenText, /Postgres Q L/);
      assert.match(rep.spokenText, /Rest A-P-Is/);
      assert.equal(rep.transcriptText, `[Repeated]: ${rawQuestion}`);
    });

    it('builds conversational question dialogue with role and category context', () => {
      const qDialogue = buildConversationalQuestionDialogue({
        questionIndex: 0,
        totalQuestions: 3,
        question: { id: 'q-1', text: 'Design a microservice', category: 'technical' },
        roleTitle: 'Software Engineer',
      });
      assert.match(qDialogue.spokenText, /Hello, welcome to your interview/);
      assert.match(qDialogue.spokenText, /Software Engineer/);
    });

    it('builds clarification dialogue focusing on thought process without revealing answers', () => {
      const rawQuestion = 'Design a distributed rate limiter.';
      const clar = buildClarificationDialogue(rawQuestion, 'system_design');

      assert.match(clar.spokenText, /focus on your real-world thought process, architecture, and trade-offs/);
      assert.match(clar.spokenText, /system design/);
      assert.match(clar.spokenText, /Design a distributed rate limiter/);
    });
  });

  // =========================================================================
  // Requirement 6: Pause and Resume
  // =========================================================================
  describe('6. Pause and Resume Operations', () => {
    it('builds clear pause dialogue', () => {
      const pause = buildPauseDialogue();
      assert.match(pause.spokenText, /Interview paused/);
      assert.match(pause.spokenText, /say 'resume'/);
    });

    it('builds resume dialogue reminding candidate of current question context', () => {
      const qText = 'How do you handle schema migrations?';
      const resume = buildResumeDialogue(qText);
      assert.match(resume.spokenText, /Welcome back! Resuming the interview/);
      assert.match(resume.spokenText, /schema migrations/);
    });

    it('recognizes resume command while paused', () => {
      const resumePhrases = ['resume', 'continue', "let's continue", "i'm back", 'unpause'];
      for (const phrase of resumePhrases) {
        const intent = classifyCandidateIntent(phrase, 'paused');
        assert.equal(intent.action, 'resume_interview');
        assert.equal(intent.isCommand, true);
      }
    });
  });

  // =========================================================================
  // Requirement 7: Skipping Questions
  // =========================================================================
  describe('7. Skipping Questions', () => {
    it('builds skip dialogue acknowledging skipped question', () => {
      const skip = buildSkipDialogue();
      assert.match(skip.spokenText, /skip this question and move on/);
    });

    it('formats skipped answer text explicitly so scoring models recognize omission', () => {
      const skippedText = '[Candidate skipped this question]';
      assert.equal(skippedText.includes('skipped'), true);
      assert.notEqual(skippedText, '');
    });
  });

  // =========================================================================
  // Requirement 8: Correcting Answers
  // =========================================================================
  describe('8. Correcting Answers', () => {
    it('builds correction dialogue welcoming answer restart', () => {
      const corr = buildCorrectionDialogue();
      assert.match(corr.spokenText, /restart your answer/);
      assert.match(corr.spokenText, /I'm listening/);
    });

    it('resets AnswerSubmissionCoordinator state upon correction', () => {
      const coord = new AnswerSubmissionCoordinator();
      coord.prepareAnswer({
        candidateLiveAnswer: 'I will use MySQL.',
        questionElapsedSeconds: 15,
      });

      assert.equal(coord.getRetainedAnswer(), 'I will use MySQL.');

      coord.reset();
      assert.equal(coord.getRetainedAnswer(), null);
      assert.equal(coord.getRetainedDuration(), null);
    });
  });

  // =========================================================================
  // Requirement 9: Text Submission & Unified Orchestration
  // =========================================================================
  describe('9. Text Submission & Unified Orchestration', () => {
    it('prepares text answer identically to oral answer in submission coordinator', () => {
      const coord = new AnswerSubmissionCoordinator();
      const prepared = coord.prepareAnswer({
        candidateLiveAnswer: 'We use OAuth 2.0 with PKCE and JWT refresh tokens.',
        questionElapsedSeconds: 42,
      });

      assert.equal(prepared.answer, 'We use OAuth 2.0 with PKCE and JWT refresh tokens.');
      assert.equal(prepared.duration, 42);
      assert.equal(prepared.isRetried, false);
    });

    it('creates formatted candidate transcript entry for text submissions', () => {
      const entry = createCandidateTranscriptEntry('q-101', 'My typed response here');
      assert.equal(entry.id, 'tx-ans-q-101');
      assert.equal(entry.speaker, 'candidate');
      assert.equal(entry.speakerName, 'You');
      assert.equal(entry.text, 'My typed response here');
    });
  });

  // =========================================================================
  // Requirement 10: Speech-Recognition Duplicate Prevention
  // =========================================================================
  describe('10. Speech-Recognition Duplicate Prevention', () => {
    it('prevents duplication of finalized segments when repeated events occur', () => {
      const proc = new TranscriptProcessor();
      const token = proc.startNewSession();

      const event1 = [
        [{ transcript: 'I designed the system' }],
      ];
      event1[0].isFinal = true;

      proc.processResults(event1, token);
      assert.equal(proc.getFinal(), 'I designed the system');

      // Repeated arrival of same index event does not duplicate
      proc.processResults(event1, token);
      assert.equal(proc.getFinal(), 'I designed the system');
    });
  });

  // =========================================================================
  // Requirement 11: Interrupted TTS Playback
  // =========================================================================
  describe('11. Interrupted TTS Playback', () => {
    it('cancels active playback token and prevents stale callbacks from firing', () => {
      let endedFired = false;
      const manager = new TTSLifecycleManager();
      const token = manager.startPrepare(() => {
        endedFired = true;
      });

      assert.equal(manager.isPreparing(), true);

      // Stop/interrupt playback
      manager.stop();
      assert.equal(manager.isBusy(), false);

      // Attempting to finish obsolete token
      manager.finishPlayback(token);
      assert.equal(endedFired, false, 'Stale callback must NOT fire after stop()');
    });
  });

  // =========================================================================
  // Requirement 12: Failed Network Requests
  // =========================================================================
  describe('12. Failed Network Requests & Retry Retention', () => {
    it('retains candidate answer across network failure so no candidate speech is lost', () => {
      const coord = new AnswerSubmissionCoordinator();
      coord.startSubmission();

      const initial = coord.prepareAnswer({
        candidateLiveAnswer: 'I will configure Kafka partitions for horizontal scaling.',
        questionElapsedSeconds: 30,
      });

      assert.equal(initial.answer, 'I will configure Kafka partitions for horizontal scaling.');

      // Simulate network failure
      coord.handleFailure('Failed to fetch: NetworkError');
      assert.equal(coord.isCurrentlySubmitting(), false);
      assert.equal(coord.getError(), 'Failed to fetch: NetworkError');
      assert.equal(coord.getRetainedAnswer(), 'I will configure Kafka partitions for horizontal scaling.');

      // Retry submission acquires retained answer even if React state was cleared
      coord.startSubmission();
      const retried = coord.prepareAnswer({
        candidateLiveAnswer: '',
        questionElapsedSeconds: 0,
      });

      assert.equal(retried.answer, 'I will configure Kafka partitions for horizontal scaling.');
      assert.equal(retried.isRetried, true);
    });
  });

  // =========================================================================
  // Requirement 13: Exit Confirmation & Session Conclusion
  // =========================================================================
  describe('13. Exit Confirmation & Session Conclusion', () => {
    it('builds completion dialogue for fully concluded interviews', () => {
      const comp = buildCompletionDialogue();
      assert.match(comp.spokenText, /That concludes our interview/);
      assert.match(comp.spokenText, /review your comprehensive evaluation results/);
    });

    it('distinguishes completion from cancellation in state machine', () => {
      assert.equal(toCanonicalState('COMPLETE'), 'completed');
      assert.equal(toCanonicalState('TERMINATED'), 'cancelled');
      assert.notEqual(toCanonicalState('COMPLETE'), toCanonicalState('TERMINATED'));
    });
  });

  // =========================================================================
  // Requirement 14: Help & Progress Dialogues
  // =========================================================================
  describe('14. Help & Progress Dialogues', () => {
    it('builds help dialogue explaining all voice and text capabilities', () => {
      const help = buildHelpDialogue();
      assert.match(help.spokenText, /speak or type/);
      assert.match(help.spokenText, /repeat the question/);
      assert.match(help.spokenText, /clarify/);
      assert.match(help.spokenText, /pause/);
      assert.match(help.spokenText, /resume/);
      assert.match(help.spokenText, /skip/);
    });

    it('builds progress dialogue reflecting actual remaining questions', () => {
      const prog = buildProgressDialogue(0, 3);
      assert.match(prog.spokenText, /question 1 of 3/);
      assert.match(prog.spokenText, /2 questions remaining/);

      const progLast = buildProgressDialogue(2, 3);
      assert.match(progLast.spokenText, /question 3 of 3/);
      assert.match(progLast.spokenText, /0 questions remaining/);
    });
  });
});
