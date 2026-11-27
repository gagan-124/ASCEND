import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  AlertTriangle,
  ShieldAlert,
  ArrowRight,
  Volume2,
  Mic,
  Play,
  Sparkles,
  Info,
} from 'lucide-react';

import { useInterviewStore } from '@/stores/interviewStore';
import { interviewsApi } from '@/services/api/interviews';
import {
  PreFlightDeviceCheck,
  AIInterviewer,
  CandidateCamera,
  ConversationPanel,
  InterviewTopBar,
  InterviewBottomControls,
  ProctoringFooter,
  ProctoringManager,
  InterviewInitOverlay,
  type InterviewInitStep,
  type TranscriptEntry,
  useUserMedia,
  useVoiceSynthesizer,
  createConfiguredTTSProvider,
  normalizeTextForSpeech,
  useProctoring,
  useFaceDetection,
  useSpeechRecognition,
  AnswerSubmissionCoordinator,
  createCandidateTranscriptEntry,
  appendTranscriptEntryDedup,
  stopAllInterviewMediaStreams,
  toCanonicalState,
  classifyCandidateIntent,
  buildIntroWelcomeDialogue,
  buildIntroBackgroundDialogue,
  buildIntroReadinessDialogue,
  buildPrematureReadinessDialogue,
  buildSkipIntroDialogue,
  buildTransitionToFirstQuestionDialogue,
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
  buildConversationalQuestionDialogue,
  DeviceProctoringTracker,
  shouldInterceptEscape,
  END_INTERVIEW_CONFIRMATION,
  attemptRestoreFullscreen,
  attemptExitFullscreen,
} from '@/features/interview';
import { processRawEvaluationToResult, type TranscriptLine } from '@/features/results';
import type { InterviewState } from '@/config/interviewConfig';
import type { TerminationReason, CreateInterviewPayload } from '@/types/interview';
import { INTERVIEW_ROLES } from '@/pages/InterviewSetup/data/roles';

export function InterviewRoomPage() {
  const navigate = useNavigate();

  const {
    setupConfig,
    sessionId,
    questions,
    currentQuestionIndex,
    setSession,
    nextQuestion,
    appendOrAdvanceQuestion,
    setQuestionAnswer,
    resetSession,
  } = useInterviewStore();

  const currentQuestion = questions[currentQuestionIndex] || null;
  const [candidateLiveAnswer, setCandidateLiveAnswer] = useState('');
  const [isSubmittingAnswer, setIsSubmittingAnswer] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const submissionCoordinatorRef = useRef<AnswerSubmissionCoordinator | null>(null);
  if (!submissionCoordinatorRef.current) {
    submissionCoordinatorRef.current = new AnswerSubmissionCoordinator();
  }
  const isMountedRef = useRef(true);
  const lastSpokenQuestionIdRef = useRef<string | null>(null);

  // Room State Machine
  const [deviceCheckComplete, setDeviceCheckComplete] = useState<boolean>(Boolean(sessionId));
  const [initStep, setInitStep] = useState<InterviewInitStep | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<InterviewState>('initializing');

  const [showEndModal, setShowEndModal] = useState(false);
  const previousRoomStateRef = useRef<InterviewState>('asking_question');

  // Conversational Lifecycle Refs
  const hasIntroducedRef = useRef(false);
  const [introStep, setIntroStep] = useState<
    'welcome' | 'candidate_intro' | 'background' | 'awaiting_readiness' | 'done'
  >('welcome');
  const introStepRef = useRef<
    'welcome' | 'candidate_intro' | 'background' | 'awaiting_readiness' | 'done'
  >('welcome');
  useEffect(() => {
    introStepRef.current = introStep;
  }, [introStep]);
  const hasCandidateConfirmedReadinessRef = useRef(false);
  const hasSpokenQuestionIdMap = useRef<Set<string>>(new Set());

  // Audio & Media State
  const [isMicMuted, setIsMicMuted] = useState(false);
  const isMicMutedRef = useRef(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [candidateAudioLevel, setCandidateAudioLevel] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [questionElapsedSeconds, setQuestionElapsedSeconds] = useState(0);
  const hasRecoveredRef = useRef(false);
  const isTerminatedRef = useRef(false);
  const pendingInterviewIdRef = useRef<string | null>(null);
  const isInitializingRef = useRef(false);
  const [isRetrying, setIsRetrying] = useState(false);

  // Limited Device-State Proctoring State
  const [proctoringViolationCount, setProctoringViolationCount] = useState(0);
  const [proctoringWarningMessage, setProctoringWarningMessage] = useState<string | null>(null);
  const deviceProctoringTrackerRef = useRef<DeviceProctoringTracker | null>(null);

  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);

  // Transcript Data
  const [transcriptEntries, setTranscriptEntries] = useState<TranscriptEntry[]>([]);

  const candidateVideoRef = useRef<HTMLVideoElement | null>(null);

  // 1. Candidate User Media Stream Hook
  const media = useUserMedia();
  const { stream: candidateStream, requestMedia: requestCandidateMedia, stopTracks } = media;

  // 3. TTS Hook with configured Deepgram Aura provider
  const ttsProvider = useMemo(
    () => createConfiguredTTSProvider(undefined, { interviewId: sessionId || undefined }),
    [sessionId]
  );
  const {
    speak,
    stop: stopTTS,
    isSpeaking: isTtsSpeaking,
    isBusy: isTtsBusy,
    audioLevel: ttsAudioLevel,
    activeProvider,
    resumeAudioContext,
  } = useVoiceSynthesizer(ttsProvider);

  // 4. Centralized Candidate Input Orchestrator (Forward declaration)
  const handleCandidateInputRef = useRef<((text: string, source: 'voice' | 'text') => void) | null>(
    null
  );

  // 5. Speech Recognition Hook for Candidate Oral Response
  const {
    isListening: isSpeechListening,
    transcript: speechTranscript,
    isSupported: isSpeechSupported,
    startListening: startSpeechRecognition,
    stopListening: stopSpeechRecognition,
    resetTranscript: resetSpeechTranscript,
  } = useSpeechRecognition({
    continuous: true,
    interimResults: true,
    onResult: (latestTranscript) => {
      resetCandidateInactivity();
      if (!latestTranscript.trim()) return;

      const canonical = toCanonicalState(roomState);
      if (canonical === 'introduction') {
        const intent = classifyCandidateIntent(latestTranscript, 'introduction');
        if (
          intent.action === 'skip_intro' ||
          intent.action === 'premature_readiness' ||
          intent.action === 'help'
        ) {
          handleCandidateInputRef.current?.(latestTranscript, 'voice');
          return;
        }
      }
      if (canonical === 'awaiting_readiness') {
        const intent = classifyCandidateIntent(latestTranscript, 'awaiting_readiness');
        if (
          intent.action === 'confirm_readiness' ||
          intent.action === 'decline_readiness' ||
          intent.action === 'help' ||
          intent.action === 'end_interview'
        ) {
          handleCandidateInputRef.current?.(latestTranscript, 'voice');
          return;
        }
      }

      setCandidateLiveAnswer(latestTranscript);
    },
  });

  // Candidate Mic VAD indicator: candidate is speaking when candidate mic level > 8
  const isCandidateSpeaking = candidateAudioLevel > 8 && !isMicMuted;

  // Centralized Terminal Media Cleanup
  const stopCandidateMedia = useCallback(() => {
    console.log(
      '[ASCEND Media Lifecycle] Executing complete media cleanup: stopping all tracks and audio.'
    );
    stopTTS();
    stopSpeechRecognition();
    stopTracks();
    stopAllInterviewMediaStreams();
    if (candidateVideoRef.current) {
      candidateVideoRef.current.srcObject = null;
    }
    setCandidateAudioLevel(0);
  }, [stopTTS, stopSpeechRecognition, stopTracks]);

  const handleViewResults = useCallback(async () => {
    stopCandidateMedia();
    const targetId = sessionId || 'int-2026-0918-78a';

    const mappedTranscript: TranscriptLine[] = transcriptEntries.map((t) => ({
      id: t.id,
      speaker:
        t.speaker === 'ai' || t.speakerName?.toLowerCase().includes('ira') ? 'IRA' : 'CANDIDATE',
      speakerName: t.speakerName,
      text: t.text,
      timestamp: t.timestamp,
    }));

    await processRawEvaluationToResult({
      sessionId: targetId,
      roleTitle: setupConfig.selectedRoleTitle || 'SOFTWARE ENGINEER',
      experienceLevel: setupConfig.experienceLevel || 'Mid',
      rawAnswers: [],
      transcript: mappedTranscript,
    });

    resetSession();
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    navigate(`/results/${targetId}`);
  }, [sessionId, transcriptEntries, setupConfig, stopCandidateMedia, resetSession, navigate]);

  // Memoized termination callback to prevent reference churn
  const handleOnTerminated = useCallback((reason: TerminationReason) => {
    void reason;
    stopCandidateMedia();
  }, [stopCandidateMedia]);

  // 6. Proctoring & Session Management Hook
  const {
    isTerminated,
    terminationReason,
    warningLevel,
    mediaWarningCount,
    isMediaPaused,
    mediaPauseMessage,
    resetCandidateInactivity,
    handleTerminate,
  } = useProctoring({
    sessionId,
    currentState: roomState,
    candidateSpeaking: isCandidateSpeaking,
    stream: candidateStream,
    enableStrictProctoring: false,
    onTerminated: handleOnTerminated,
  });

  // 6b. Limited Device-State Proctoring Tracker Initialization & Camera Arming
  if (!deviceProctoringTrackerRef.current) {
    deviceProctoringTrackerRef.current = new DeviceProctoringTracker({
      maxViolations: 4,
      sessionId,
      persistState: true,
      onViolation: (count, msg) => {
        setProctoringViolationCount(count);
        setProctoringWarningMessage(msg);
      },
      onTerminated: (reason) => {
        handleTerminate(reason);
      },
    });
  }

  // Synchronize session ID and restore state if reloaded
  useEffect(() => {
    if (sessionId && deviceProctoringTrackerRef.current) {
      deviceProctoringTrackerRef.current.setSessionId(sessionId);
      const restoredCount = deviceProctoringTrackerRef.current.getViolationCount();
      setProctoringViolationCount(restoredCount);
      const restoredMsg = deviceProctoringTrackerRef.current.getLastWarningMessage();
      if (restoredMsg) {
        setProctoringWarningMessage(restoredMsg);
      }
      if (deviceProctoringTrackerRef.current.getIsTerminated()) {
        handleTerminate('PROCTORING_LIMIT_EXCEEDED');
      }
    }
  }, [sessionId, handleTerminate]);

  // Arm camera monitoring when live video track is present and camera is not turned off
  useEffect(() => {
    if (deviceCheckComplete && candidateStream && !isCameraOff) {
      const videoTracks = candidateStream.getVideoTracks();
      if (videoTracks.length > 0 && videoTracks[0].enabled) {
        deviceProctoringTrackerRef.current?.armCamera();
      }
    }
  }, [deviceCheckComplete, candidateStream, isCameraOff]);

  // 6c. Continuous In-Interview Face Presence Monitoring
  const isCandidateCameraActive = Boolean(
    deviceCheckComplete &&
      candidateStream &&
      !isCameraOff &&
      candidateStream.getVideoTracks().length > 0 &&
      candidateStream.getVideoTracks()[0].readyState === 'live' &&
      candidateStream.getVideoTracks()[0].enabled
  );

  const {
    faceCount: inInterviewFaceCount,
    faceState: inInterviewFaceState,
  } = useFaceDetection({
    stream: candidateStream,
    videoRef: candidateVideoRef,
    enabled: isCandidateCameraActive && !isTerminated,
    requiredConsecutiveFrames: 6,
    detectionIntervalMs: 200,
  });

  const [inInterviewFaceWarning, setInInterviewFaceWarning] = useState<string | null>(null);

  useEffect(() => {
    if (!isCandidateCameraActive || isTerminated) {
      setInInterviewFaceWarning(null);
      return;
    }

    if (inInterviewFaceState === 'NO_FACE' || inInterviewFaceState === 'MULTIPLE_FACES') {
      const type = inInterviewFaceState;
      const warning =
        type === 'NO_FACE'
          ? 'No face detected. Please position yourself in front of the camera.'
          : 'Multiple faces detected. Only the candidate should be visible.';
      setInInterviewFaceWarning(warning);

      let subsequentInterval: ReturnType<typeof setInterval> | null = null;

      // Grace period: allow 10 seconds to re-center before recording sustained violation
      const graceTimer = setTimeout(() => {
        if (!isMountedRef.current || isTerminatedRef.current) return;
        const res = deviceProctoringTrackerRef.current?.recordSustainedFaceViolation(type);
        if (res?.isNewViolation) {
          setProctoringViolationCount(res.violationCount);
          setProctoringWarningMessage(res.warningMessage);
        }

        if (res?.isTerminated) {
          return;
        }

        // If candidate remains continuously absent, schedule subsequent violations with cooldown
        subsequentInterval = setInterval(() => {
          if (!isMountedRef.current || isTerminatedRef.current) {
            if (subsequentInterval) clearInterval(subsequentInterval);
            return;
          }
          const subRes = deviceProctoringTrackerRef.current?.recordSustainedFaceViolation(type, {
            allowSubsequent: true,
          });
          if (subRes?.isNewViolation) {
            setProctoringViolationCount(subRes.violationCount);
            setProctoringWarningMessage(subRes.warningMessage);
          }
          if (subRes?.isTerminated) {
            if (subsequentInterval) clearInterval(subsequentInterval);
          }
        }, 10000);
      }, 10000);

      return () => {
        clearTimeout(graceTimer);
        if (subsequentInterval) {
          clearInterval(subsequentInterval);
        }
      };
    } else {
      setInInterviewFaceWarning(null);
      deviceProctoringTrackerRef.current?.recoverFacePresence();
    }
  }, [isCandidateCameraActive, isTerminated, inInterviewFaceState]);

  // Handle Room State transition to/from MEDIA_PAUSED while preserving previous valid state
  useEffect(() => {
    if (isMediaPaused && roomState !== 'MEDIA_PAUSED' && roomState !== 'paused') {
      previousRoomStateRef.current = roomState;
      setRoomState('paused');
    } else if (!isMediaPaused && (roomState === 'MEDIA_PAUSED' || roomState === 'paused')) {
      if (previousRoomStateRef.current && previousRoomStateRef.current !== 'paused') {
        setRoomState(previousRoomStateRef.current);
      }
    }
  }, [isMediaPaused, roomState]);

  // Track termination and clean up tracks strictly on unmount
  useEffect(() => {
    isTerminatedRef.current = isTerminated;
    if (isTerminated) {
      stopCandidateMedia();
    }
  }, [isTerminated, stopCandidateMedia]);

  useEffect(() => {
    return () => {
      isMountedRef.current = false;
      stopCandidateMedia();
    };
  }, [stopCandidateMedia]);


  const handleCancelEndModal = useCallback(async () => {
    setShowEndModal(false);
    await attemptRestoreFullscreen();
  }, []);

  // 6d. Keyboard Escape Listener: Intercepts Escape to open End Interview dialog
  useEffect(() => {
    const isRoomActive = Boolean(deviceCheckComplete && !isTerminated);
    if (!isRoomActive) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (showEndModal && (e.key === 'Escape' || e.key === 'Esc')) {
        e.preventDefault();
        handleCancelEndModal();
        return;
      }
      if (shouldInterceptEscape(e, { isRoomActive: true, isModalOpen: showEndModal })) {
        e.preventDefault();
        setShowEndModal(true);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [deviceCheckComplete, isTerminated, showEndModal, handleCancelEndModal]);

  // Helper: Append IRA message to chat and transcript safely with deduplication
  const addIraDialogueEntry = useCallback((text: string, idPrefix = 'tx-ira') => {
    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setTranscriptEntries((prev) => {
      if (prev.length > 0 && prev[prev.length - 1].speaker === 'ai' && prev[prev.length - 1].text === text) {
        return prev;
      }
      return [
        ...prev,
        {
          id: `${idPrefix}-${Date.now()}`,
          speaker: 'ai',
          speakerName: 'Interviewer (IRA)',
          text,
          timestamp,
        },
      ];
    });
  }, []);

  // 7. Authoritative Backend Session Validation & Refresh Recovery on Mount
  useEffect(() => {
    if (!sessionId || hasRecoveredRef.current) return;
    hasRecoveredRef.current = true;

    interviewsApi
      .getSession(sessionId)
      .then((session) => {
        if (!session) return;
        if (session.currentState === 'TERMINATED') {
          stopCandidateMedia();
          handleTerminate(session.terminationReason || 'PAGE_RELOAD');
        } else if (session.currentState === 'COMPLETE') {
          stopCandidateMedia();
          handleViewResults();
        } else if (session.questions && session.questions.length > 0) {
          // Restore questions and resume at the first unanswered question
          setSession(session.id, session.questions, session.currentQuestionIndex);

          // If any questions were already answered or intro was previously completed, do not repeat introduction
          const hasPriorAnswers = session.questions.some(
            (q) => q.candidateResponse && q.candidateResponse.trim().length > 0
          );
          const isIntroDoneInStorage =
            typeof sessionStorage !== 'undefined' &&
            Boolean(session.id) &&
            sessionStorage.getItem('ascend_intro_done_' + session.id) === 'true';

          if (hasPriorAnswers || isIntroDoneInStorage) {
            hasIntroducedRef.current = true;
            hasCandidateConfirmedReadinessRef.current = true;
            setIntroStep('done');
            introStepRef.current = 'done';
          }

          // Populate transcript history from already persisted answers
          const historicalEntries: TranscriptEntry[] = [];
          session.questions.forEach((q, idx) => {
            if (q.candidateResponse && q.candidateResponse.trim().length > 0) {
              historicalEntries.push({
                id: `hist-q-${q.id}`,
                speaker: 'ai',
                speakerName: 'Interviewer (IRA)',
                text: `Question ${idx + 1} (${q.category.toUpperCase()}): ${q.text}`,
                timestamp: 'Saved',
              });
              historicalEntries.push({
                id: `hist-ans-${q.id}`,
                speaker: 'candidate',
                speakerName: 'You',
                text: q.candidateResponse,
                timestamp: 'Saved',
              });
            }
          });

          if (historicalEntries.length > 0) {
            setTranscriptEntries((prev) => {
              const existingIds = new Set(prev.map((e) => e.id));
              const newEntries = historicalEntries.filter((e) => !existingIds.has(e.id));
              return [...prev, ...newEntries];
            });
          }
        }
      })
      .catch((err) => {
        console.error('[InterviewRoom] Session recovery error:', err);
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('not found') || msg.includes('P0002')) {
          resetSession();
          setDeviceCheckComplete(false);
          setInitError('Previous interview session not found. Please start a new interview.');
        }
      });
  }, [sessionId, setSession, stopCandidateMedia, handleTerminate, handleViewResults, resetSession]);

  // 8. Deliver Specific Question by Index
  const playQuestion = useCallback(
    (qIndex: number) => {
      if (!questions || !questions[qIndex] || isTerminatedRef.current) return;
      const q = questions[qIndex];
      const questionId = q.id;
      lastSpokenQuestionIdRef.current = questionId;
      hasSpokenQuestionIdMap.current.add(questionId);

      submissionCoordinatorRef.current?.reset();
      setSubmissionError(null);
      setCandidateLiveAnswer('');
      resetSpeechTranscript();
      setQuestionElapsedSeconds(0);
      setRoomState('asking_question');

      // 1. Explicitly stop active speech recognition before question playback starts
      stopSpeechRecognition();

      // 2. Append to transcript panel
      const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setTranscriptEntries((prev) => {
        const qEntryId = `tx-q-${questionId}`;
        if (prev.some((e) => e.id === qEntryId)) return prev;
        return [
          ...prev,
          {
            id: qEntryId,
            speaker: 'ai',
            speakerName: 'Interviewer (IRA)',
            text: `Question ${qIndex + 1} (${q.category.toUpperCase()}): ${q.text}`,
            timestamp,
          },
        ];
      });

      // 3. Play question audio and transition to awaiting_answer
      const dialogue = buildConversationalQuestionDialogue({
        questionIndex: qIndex,
        totalQuestions: questions.length,
        question: q,
        roleTitle: setupConfig.selectedRoleTitle,
        previousAnswer: qIndex > 0 ? questions[qIndex - 1]?.candidateResponse : null,
      });

      speak(dialogue.spokenText, () => {
        if (lastSpokenQuestionIdRef.current !== questionId) return;
        if (isTerminatedRef.current) return;
        setRoomState('awaiting_answer');
        if (isMicMutedRef.current) return;
        if (isSpeechSupported) {
          startSpeechRecognition();
        }
      });
    },
    [
      questions,
      setupConfig.selectedRoleTitle,
      speak,
      stopSpeechRecognition,
      startSpeechRecognition,
      resetSpeechTranscript,
      isSpeechSupported,
    ]
  );

  // 9. Deliver Interview Introduction (Precedes Question 1)
  const playIntroduction = useCallback(() => {
    if (hasIntroducedRef.current || isTerminatedRef.current) return;
    hasIntroducedRef.current = true;
    setRoomState('introduction');
    setIntroStep('candidate_intro');
    introStepRef.current = 'candidate_intro';
    stopSpeechRecognition();

    const intro = buildIntroWelcomeDialogue({
      roleTitle: setupConfig.selectedRoleTitle,
      difficulty: setupConfig.difficulty,
      mode: setupConfig.mode || 'role',
    });

    addIraDialogueEntry(intro.transcriptText, 'tx-intro');

    speak(intro.spokenText, () => {
      if (!isMountedRef.current || isTerminatedRef.current) return;
      setRoomState('introduction');
      if (isSpeechSupported && !isMicMutedRef.current) {
        startSpeechRecognition();
      }
    });
  }, [
    setupConfig.selectedRoleTitle,
    setupConfig.difficulty,
    setupConfig.mode,
    speak,
    stopSpeechRecognition,
    startSpeechRecognition,
    isSpeechSupported,
    addIraDialogueEntry,
  ]);

  // 10. Pause & Resume Operations
  const handlePauseInterview = useCallback(() => {
    const current = toCanonicalState(roomState);
    if (current === 'paused') {
      return;
    }
    stopTTS();
    stopSpeechRecognition();
    previousRoomStateRef.current = roomState;
    setRoomState('paused');

    const pauseDialogue = buildPauseDialogue();
    addIraDialogueEntry(pauseDialogue.transcriptText, 'tx-pause');
  }, [roomState, stopTTS, stopSpeechRecognition, addIraDialogueEntry]);

  const handleResumeInterview = useCallback(() => {
    const current = toCanonicalState(roomState);
    if (current !== 'paused') {
      return;
    }
    stopTTS();
    setRoomState('resuming');

    const resumeDialogue = buildResumeDialogue(currentQuestion?.text);
    addIraDialogueEntry(resumeDialogue.transcriptText, 'tx-resume');

    speak(resumeDialogue.spokenText, () => {
      if (!isMountedRef.current || isTerminatedRef.current) return;
      const prevCanonical = toCanonicalState(previousRoomStateRef.current);
      const targetState =
        prevCanonical === 'awaiting_readiness' || prevCanonical === 'introduction'
          ? 'awaiting_readiness'
          : 'awaiting_answer';

      setRoomState(targetState);
      if (isSpeechSupported && !isMicMutedRef.current) {
        startSpeechRecognition();
      }
    });
  }, [
    currentQuestion,
    speak,
    startSpeechRecognition,
    stopTTS,
    isSpeechSupported,
    addIraDialogueEntry,
  ]);

  // 11. Skip Active Question Operation
  const handleSkipQuestion = useCallback(async () => {
    if (!currentQuestion || isSubmittingAnswer) return;
    setIsSubmittingAnswer(true);
    stopTTS();
    stopSpeechRecognition();

    try {
      const skipDialogue = buildSkipDialogue();
      addIraDialogueEntry(skipDialogue.transcriptText, 'tx-skip');

      let turnRes: Awaited<ReturnType<typeof interviewsApi.submitAnswer>> | null = null;
      if (sessionId && currentQuestion) {
        turnRes = await interviewsApi.submitAnswer(sessionId, {
          questionId: currentQuestion.id,
          transcriptText: '[Candidate skipped this question]',
          durationSeconds: questionElapsedSeconds,
        });
      }

      if (currentQuestion) {
        setQuestionAnswer(currentQuestion.id, '[Candidate skipped this question]');
      }

      setCandidateLiveAnswer('');
      resetSpeechTranscript();
      setQuestionElapsedSeconds(0);

      if (turnRes?.nextQuestion) {
        appendOrAdvanceQuestion(turnRes.nextQuestion);
      } else if (turnRes?.interviewShouldComplete) {
        await handleViewResults();
      } else if (currentQuestionIndex < questions.length - 1) {
        nextQuestion();
      } else {
        await handleViewResults();
      }
    } catch (err) {
      console.error('[InterviewRoom] Error skipping question:', err);
      const msg = err instanceof Error ? err.message : 'Failed to skip question';
      setSubmissionError(msg);
    } finally {
      if (isMountedRef.current) {
        setIsSubmittingAnswer(false);
      }
    }
  }, [
    currentQuestion,
    isSubmittingAnswer,
    sessionId,
    questionElapsedSeconds,
    currentQuestionIndex,
    questions.length,
    nextQuestion,
    appendOrAdvanceQuestion,
    setQuestionAnswer,
    handleViewResults,
    resetSpeechTranscript,
    stopTTS,
    stopSpeechRecognition,
    addIraDialogueEntry,
  ]);

  // 12. Candidate Readiness Confirmation
  const handleConfirmReadiness = useCallback(() => {
    if (hasCandidateConfirmedReadinessRef.current) return;
    hasCandidateConfirmedReadinessRef.current = true;
    setIntroStep('done');
    introStepRef.current = 'done';
    if (sessionId) {
      try {
        sessionStorage.setItem('ascend_intro_done_' + sessionId, 'true');
      } catch {
        // Safe to ignore session storage availability errors
      }
    }
    stopTTS();
    stopSpeechRecognition();
    setRoomState('asking_question');

    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setTranscriptEntries((prev) =>
      appendTranscriptEntryDedup(prev, {
        id: `tx-ready-${Date.now()}`,
        speaker: 'candidate',
        speakerName: 'You',
        text: "I'm ready to begin.",
        timestamp,
      })
    );

    const transitionDialogue = buildTransitionToFirstQuestionDialogue();
    addIraDialogueEntry(transitionDialogue.transcriptText, 'tx-start-q1');
    playQuestion(0);
  }, [stopTTS, stopSpeechRecognition, playQuestion, addIraDialogueEntry, sessionId]);

  // 12b. Explicit Skip Introduction Action
  const handleSkipIntroduction = useCallback(() => {
    stopTTS();
    stopSpeechRecognition();
    const skipDialogue = buildSkipIntroDialogue();
    addIraDialogueEntry(skipDialogue.transcriptText, 'tx-skip-intro');

    setIntroStep('done');
    introStepRef.current = 'done';
    hasIntroducedRef.current = true;
    hasCandidateConfirmedReadinessRef.current = true;
    if (sessionId) {
      try {
        sessionStorage.setItem('ascend_intro_done_' + sessionId, 'true');
      } catch {
        // Safe to ignore session storage availability errors
      }
    }

    speak(skipDialogue.spokenText, () => {
      if (!isMountedRef.current || isTerminatedRef.current) return;
      setRoomState('asking_question');
      playQuestion(0);
    });
  }, [stopTTS, stopSpeechRecognition, addIraDialogueEntry, speak, sessionId, playQuestion]);

  // 13. Centralized Unified Candidate Input Handler (Handles Voice & Text)
  const handleCandidateInput = useCallback(
    (rawText: string, source: 'voice' | 'text') => {
      const text = rawText.trim();
      if (!text) return;
      resetCandidateInactivity();

      const canonical = toCanonicalState(roomState);
      const intent = classifyCandidateIntent(text, roomState);
      console.log(
        `[InterviewRoom] Candidate input (${source}): "${text}" -> Intent: ${intent.action} (${canonical})`
      );

      // =========================================================================
      // A. Introduction & Awaiting Readiness Handling
      // =========================================================================
      if (canonical === 'awaiting_readiness' || canonical === 'introduction') {
        if (canonical === 'introduction') {
          // Explicit skip introduction
          if (intent.action === 'skip_intro') {
            handleSkipIntroduction();
            return;
          }

          // Premature readiness attempt during intro ("I'm ready") must NOT skip introduction!
          if (intent.action === 'premature_readiness') {
            stopTTS();
            stopSpeechRecognition();
            const prematureDialogue = buildPrematureReadinessDialogue(
              introStepRef.current === 'background' ? 'background' : 'candidate_intro'
            );
            addIraDialogueEntry(prematureDialogue.transcriptText, 'tx-premature-ready');
            speak(prematureDialogue.spokenText, () => {
              if (isMountedRef.current && !isTerminatedRef.current) {
                setRoomState('introduction');
                if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
              }
            });
            return;
          }

          // Multi-Turn Turn 2: Candidate Intro Response
          if (introStepRef.current === 'candidate_intro') {
            setCandidateLiveAnswer('');
            resetSpeechTranscript();
            stopTTS();
            stopSpeechRecognition();

            const candTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            setTranscriptEntries((prev) =>
              appendTranscriptEntryDedup(prev, {
                id: `tx-cand-intro-${Date.now()}`,
                speaker: 'candidate',
                speakerName: 'You',
                text,
                timestamp: candTimestamp,
              })
            );

            setIntroStep('background');
            introStepRef.current = 'background';

            const bgDialogue = buildIntroBackgroundDialogue({
              candidateIntro: text,
              roleTitle: setupConfig.selectedRoleTitle,
              mode: setupConfig.mode || undefined,
            });

            addIraDialogueEntry(bgDialogue.transcriptText, 'tx-intro-bg');
            speak(bgDialogue.spokenText, () => {
              if (isMountedRef.current && !isTerminatedRef.current) {
                setRoomState('introduction');
                if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
              }
            });
            return;
          }

          // Multi-Turn Turn 4: Candidate Background Follow-Up Response
          if (introStepRef.current === 'background') {
            setCandidateLiveAnswer('');
            resetSpeechTranscript();
            stopTTS();
            stopSpeechRecognition();

            const candTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            setTranscriptEntries((prev) =>
              appendTranscriptEntryDedup(prev, {
                id: `tx-cand-bg-${Date.now()}`,
                speaker: 'candidate',
                speakerName: 'You',
                text,
                timestamp: candTimestamp,
              })
            );

            setIntroStep('awaiting_readiness');
            introStepRef.current = 'awaiting_readiness';
            setRoomState('awaiting_readiness');

            const readyDialogue = buildIntroReadinessDialogue({
              roleTitle: setupConfig.selectedRoleTitle,
              difficulty: setupConfig.difficulty,
              questionCount: questions.length || 3,
            });

            addIraDialogueEntry(readyDialogue.transcriptText, 'tx-intro-ready');
            speak(readyDialogue.spokenText, () => {
              if (isMountedRef.current && !isTerminatedRef.current) {
                setRoomState('awaiting_readiness');
                if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
              }
            });
            return;
          }
        }

        if (canonical === 'awaiting_readiness') {
          if (intent.action === 'confirm_readiness') {
            handleConfirmReadiness();
            return;
          }

          if (intent.action === 'decline_readiness') {
            stopTTS();
            stopSpeechRecognition();
            const declineDialogue = buildReadinessDeclineDialogue();
            addIraDialogueEntry(declineDialogue.transcriptText, 'tx-decline');
            speak(declineDialogue.spokenText, () => {
              if (isMountedRef.current && !isTerminatedRef.current) {
                setRoomState('awaiting_readiness');
                if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
              }
            });
            return;
          }

          if (intent.action === 'help') {
            stopTTS();
            stopSpeechRecognition();
            const helpDialogue = buildHelpDialogue();
            addIraDialogueEntry(helpDialogue.transcriptText, 'tx-help');
            speak(helpDialogue.spokenText, () => {
              if (isMountedRef.current && !isTerminatedRef.current) {
                setRoomState('awaiting_readiness');
                if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
              }
            });
            return;
          }

          if (intent.action === 'end_interview') {
            setShowEndModal(true);
            return;
          }

          // Unclear response during readiness
          stopTTS();
          stopSpeechRecognition();
          const clarDialogue = buildReadinessClarificationDialogue();
          addIraDialogueEntry(clarDialogue.transcriptText, 'tx-clar');
          speak(clarDialogue.spokenText, () => {
            if (isMountedRef.current && !isTerminatedRef.current) {
              setRoomState('awaiting_readiness');
              if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
            }
          });
          return;
        }

        // Unclear response during readiness
        stopTTS();
        stopSpeechRecognition();
        const clarDialogue = buildReadinessClarificationDialogue();
        addIraDialogueEntry(clarDialogue.transcriptText, 'tx-clar');
        speak(clarDialogue.spokenText, () => {
          if (isMountedRef.current && !isTerminatedRef.current) {
            setRoomState('awaiting_readiness');
            if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
          }
        });
        return;
      }

      // =========================================================================
      // B. Paused State Handling
      // =========================================================================
      if (canonical === 'paused') {
        if (intent.action === 'resume_interview') {
          handleResumeInterview();
          return;
        }
        if (intent.action === 'end_interview') {
          setShowEndModal(true);
          return;
        }
        return;
      }

      // =========================================================================
      // C. Active Interview Command Handling
      // =========================================================================
      if (intent.isCommand) {
        if (intent.action === 'repeat_question') {
          if (!currentQuestion) return;
          stopTTS();
          stopSpeechRecognition();
          setRoomState('follow_up');
          const repeatDialogue = buildRepeatDialogue(currentQuestion.text);
          addIraDialogueEntry(repeatDialogue.transcriptText, 'tx-repeat');
          speak(repeatDialogue.spokenText, () => {
            if (isMountedRef.current && !isTerminatedRef.current) {
              setRoomState('awaiting_answer');
              if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
            }
          });
          return;
        }

        if (intent.action === 'clarify_question') {
          if (!currentQuestion) return;
          stopTTS();
          stopSpeechRecognition();
          setRoomState('follow_up');
          const clarifyDialogue = buildClarificationDialogue(
            currentQuestion.text,
            currentQuestion.category
          );
          addIraDialogueEntry(clarifyDialogue.transcriptText, 'tx-clarify');
          speak(clarifyDialogue.spokenText, () => {
            if (isMountedRef.current && !isTerminatedRef.current) {
              setRoomState('awaiting_answer');
              if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
            }
          });
          return;
        }

        if (intent.action === 'pause_interview') {
          handlePauseInterview();
          return;
        }

        if (intent.action === 'skip_question') {
          handleSkipQuestion();
          return;
        }

        if (intent.action === 'correct_answer') {
          stopTTS();
          stopSpeechRecognition();
          setCandidateLiveAnswer('');
          resetSpeechTranscript();
          submissionCoordinatorRef.current?.reset();
          const corrDialogue = buildCorrectionDialogue();
          addIraDialogueEntry(corrDialogue.transcriptText, 'tx-correct');
          speak(corrDialogue.spokenText, () => {
            if (isMountedRef.current && !isTerminatedRef.current) {
              setRoomState('awaiting_answer');
              if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
            }
          });
          return;
        }

        if (intent.action === 'check_progress') {
          stopTTS();
          stopSpeechRecognition();
          const progDialogue = buildProgressDialogue(currentQuestionIndex, questions.length);
          addIraDialogueEntry(progDialogue.transcriptText, 'tx-progress');
          speak(progDialogue.spokenText, () => {
            if (isMountedRef.current && !isTerminatedRef.current) {
              setRoomState('awaiting_answer');
              if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
            }
          });
          return;
        }

        if (intent.action === 'help') {
          stopTTS();
          stopSpeechRecognition();
          const hlpDialogue = buildHelpDialogue();
          addIraDialogueEntry(hlpDialogue.transcriptText, 'tx-help');
          speak(hlpDialogue.spokenText, () => {
            if (isMountedRef.current && !isTerminatedRef.current) {
              setRoomState('awaiting_answer');
              if (isSpeechSupported && !isMicMutedRef.current) startSpeechRecognition();
            }
          });
          return;
        }

        if (intent.action === 'end_interview') {
          setShowEndModal(true);
          return;
        }
      }

      // =========================================================================
      // D. Candidate Technical Answer
      // =========================================================================
      if (source === 'text') {
        setCandidateLiveAnswer((prev) => (prev ? `${prev} ${text}` : text));
      } else {
        setCandidateLiveAnswer(text);
      }
    },
    [
      roomState,
      currentQuestion,
      currentQuestionIndex,
      questions.length,
      handleConfirmReadiness,
      handlePauseInterview,
      handleResumeInterview,
      handleSkipQuestion,
      addIraDialogueEntry,
      speak,
      stopTTS,
      stopSpeechRecognition,
      startSpeechRecognition,
      resetCandidateInactivity,
      resetSpeechTranscript,
      isSpeechSupported,
    ]
  );

  useEffect(() => {
    handleCandidateInputRef.current = handleCandidateInput;
  }, [handleCandidateInput]);

  // 14. Trigger Introduction Once Device Check & Session Initialization Succeeds
  useEffect(() => {
    if (!deviceCheckComplete || !sessionId || isTerminated) return;
    if (hasIntroducedRef.current) return;

    // Begin conversational introduction
    playIntroduction();
  }, [deviceCheckComplete, sessionId, isTerminated, playIntroduction]);

  // 15. Trigger Question Vocalization when moving to subsequent questions
  useEffect(() => {
    if (!deviceCheckComplete || !currentQuestion || isTerminated) return;
    if (!hasCandidateConfirmedReadinessRef.current) return;
    if (hasSpokenQuestionIdMap.current.has(currentQuestion.id)) return;

    playQuestion(currentQuestionIndex);
  }, [deviceCheckComplete, currentQuestion, currentQuestionIndex, isTerminated, playQuestion]);

  // Request media if not already established
  useEffect(() => {
    const canonical = toCanonicalState(roomState);
    if (isTerminated || canonical === 'cancelled' || canonical === 'completed') {
      stopCandidateMedia();
      return;
    }
    if (deviceCheckComplete && !candidateStream && !isCameraOff) {
      requestCandidateMedia();
    }
  }, [
    deviceCheckComplete,
    candidateStream,
    isCameraOff,
    isTerminated,
    roomState,
    requestCandidateMedia,
    stopCandidateMedia,
  ]);

  // Session & Question Timing (paused when interview or media is paused or terminated)
  useEffect(() => {
    const canonical = toCanonicalState(roomState);
    if (
      !deviceCheckComplete ||
      isTerminated ||
      isMediaPaused ||
      canonical === 'paused' ||
      canonical === 'cancelled' ||
      canonical === 'completed'
    ) {
      return;
    }
    const timerInterval = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
      if (canonical === 'awaiting_answer' || canonical === 'asking_question') {
        setQuestionElapsedSeconds((prev) => prev + 1);
      }
    }, 1000);
    return () => clearInterval(timerInterval);
  }, [deviceCheckComplete, isTerminated, isMediaPaused, roomState]);

  // Candidate Mic VAD Analyser
  useEffect(() => {
    if (!candidateStream || isMicMuted || isTerminated) {
      setCandidateAudioLevel(0);
      return;
    }

    let animFrame: number;
    let audioCtx: AudioContext;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      audioCtx = new AudioCtx();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;

      source = audioCtx.createMediaStreamSource(candidateStream);
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      let lastUpdate = 0;
      let lastLevel = 0;

      const updateLevel = (timestamp: number) => {
        if (!analyser) return;
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
          sum += dataArray[i];
        }
        const avg = sum / dataArray.length;
        const level = Math.min(100, Math.round((avg / 128) * 100));

        if (timestamp - lastUpdate > 40 || Math.abs(level - lastLevel) > 8) {
          lastUpdate = timestamp;
          lastLevel = level;
          setCandidateAudioLevel(level);
        }

        if (level > 8) {
          resetCandidateInactivity();
        }

        animFrame = requestAnimationFrame(updateLevel);
      };

      animFrame = requestAnimationFrame(updateLevel);
    } catch {
      // Safe to ignore if candidate mic AudioContext cannot be initialized
    }

    return () => {
      if (animFrame) cancelAnimationFrame(animFrame);
      if (source) {
        try {
          source.disconnect();
        } catch {
          // Safe ignore
        }
      }
      if (analyser) {
        try {
          analyser.disconnect();
        } catch {
          // Safe ignore
        }
      }
      if (audioCtx && audioCtx.state !== 'closed') audioCtx.close().catch(() => {});
    };
  }, [candidateStream, isMicMuted, isTerminated, resetCandidateInactivity]);

  // Fullscreen Enforcement Listener (Strict Proctoring ONLY)
  useEffect(() => {
    // Normal ASCEND mock interviews do not terminate on fullscreen change.
    // If strict proctoring is enabled in future configurations, it can be enforced here.
  }, [deviceCheckComplete, isTerminated, handleTerminate]);

  // Pre-Flight Completion Handler: Initialize session and media smoothly
  const handleDeviceCheckComplete = async () => {
    if (isInitializingRef.current) return;
    isInitializingRef.current = true;
    setIsRetrying(true);

    setInitError(null);
    setInitStep('environment');

    // Attempt optional fullscreen without blocking ordinary interview if denied or unsupported
    if (
      typeof document !== 'undefined' &&
      !document.fullscreenElement &&
      document.documentElement.requestFullscreen
    ) {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        // Optional for ordinary mock interviews - proceed smoothly
      }
    }

    try {
      await resumeAudioContext();

      setInitStep('media');
      if (!candidateStream && !isCameraOff) {
        await requestCandidateMedia().catch(() => {});
      }

      setInitStep('session');
      const roleObj = setupConfig.selectedRoleId
        ? INTERVIEW_ROLES.find((r) => r.id === setupConfig.selectedRoleId)
        : setupConfig.selectedRoleTitle
        ? INTERVIEW_ROLES.find((r) => r.title.toLowerCase() === setupConfig.selectedRoleTitle.toLowerCase())
        : null;

      const resumeSkills = setupConfig.parsedResume?.skills?.flatMap((s) => s.items) || [];
      const intelSkills = setupConfig.candidateIntelligence?.keyInfo?.coreSkills || [];
      const roleSkills = roleObj?.skills || [];
      const allSkills = Array.from(new Set([...resumeSkills, ...intelSkills, ...roleSkills])).slice(0, 15);

      const existingSessionQuestions = useInterviewStore.getState().questions || [];
      const previousQuestions = existingSessionQuestions
        .map((q) => q.text)
        .filter((text): text is string => typeof text === 'string' && text.trim().length > 0);

      const mode = setupConfig.mode || 'role';
      const payload: CreateInterviewPayload = {
        mode,
        roleTitle: setupConfig.selectedRoleTitle || roleObj?.title || 'Software Engineer',
        roleDescription: roleObj?.description || undefined,
        experienceLevel: setupConfig.experienceLevel || 'Mid',
        selectedRoleId: setupConfig.selectedRoleId || roleObj?.id || undefined,
        selectedField: setupConfig.selectedField || roleObj?.fieldId || undefined,
        difficulty: setupConfig.difficulty,
        focusArea: setupConfig.focusArea,
        skills: allSkills.length > 0 ? allSkills : undefined,
        jobDescription: setupConfig.jobDescription || undefined,
        resumeId: setupConfig.resumeId || undefined,
        parsedResume: setupConfig.parsedResume || undefined,
        candidateIntelligence: setupConfig.candidateIntelligence || undefined,
        previousQuestions: previousQuestions.length > 0 ? previousQuestions : undefined,
        interviewId: pendingInterviewIdRef.current || undefined,
      };

      const session = await interviewsApi.createSession(payload);
      pendingInterviewIdRef.current = session.id;
      setSession(session.id, session.questions);

      setInitStep('ready');
      setTimeout(() => {
        setDeviceCheckComplete(true);
        setInitStep(null);
        setRoomState('introduction');
      }, 400);
    } catch (err) {
      console.error('[InterviewRoom] Session creation failed:', err);
      const message = err instanceof Error ? err.message : 'Failed to generate interview questions';
      setInitError(message);
      setInitStep('session');
    } finally {
      isInitializingRef.current = false;
      setIsRetrying(false);
    }
  };

  const handleDeviceCheckCancel = () => {
    isInitializingRef.current = false;
    setIsRetrying(false);
    pendingInterviewIdRef.current = null;
    setInitError(null);
    setInitStep(null);
    stopCandidateMedia();
    if (window.history.length > 1) {
      navigate(-1);
    } else if (setupConfig.mode === 'resume') {
      navigate('/interview/setup?mode=resume');
    } else {
      navigate('/interview/setup?mode=role');
    }
  };

  // Hardware Toggles
  const handleToggleMic = () => {
    resetCandidateInactivity();
    const nextMuted = !isMicMutedRef.current;
    if (candidateStream && candidateStream.getAudioTracks().length > 0) {
      const track = candidateStream.getAudioTracks()[0];
      track.enabled = !nextMuted;
    }
    setIsMicMuted(nextMuted);
    isMicMutedRef.current = nextMuted;
    if (nextMuted) {
      stopSpeechRecognition();
      if (deviceCheckComplete && !isTerminated) {
        const res = deviceProctoringTrackerRef.current?.recordIntentionalMicDisable();
        if (res?.isNewViolation) {
          setProctoringViolationCount(res.violationCount);
          setProctoringWarningMessage(res.warningMessage);
        }
      }
    } else {
      if (deviceCheckComplete && !isTerminated) {
        deviceProctoringTrackerRef.current?.reEnableMic();
      }
      if (isSpeechSupported && deviceCheckComplete && !isTerminated && !isTtsBusy) {
        startSpeechRecognition();
      }
    }
  };

  const handleReplayQuestion = () => {
    if (!currentQuestion || isTtsBusy) return;
    const questionId = currentQuestion.id;
    stopSpeechRecognition();
    const spokenText = normalizeTextForSpeech(currentQuestion.text);
    speak(spokenText, () => {
      if (lastSpokenQuestionIdRef.current !== questionId) return;
      if (isTerminatedRef.current || isMicMutedRef.current) return;
      if (isSpeechSupported) {
        startSpeechRecognition();
      }
    });
  };

  const handleNextQuestion = async () => {
    const coordinator = submissionCoordinatorRef.current!;
    if (!coordinator.startSubmission()) {
      console.warn('[InterviewRoom] Concurrent answer submission prevented.');
      return;
    }
    setIsSubmittingAnswer(true);
    setRoomState('processing_answer');

    try {
      stopTTS();

      let flushedTranscript = '';
      if (!coordinator.getRetainedAnswer()) {
        flushedTranscript = stopSpeechRecognition();
      }

      const { answer: finalAnswer, duration: durationToPersist } = coordinator.prepareAnswer({
        flushedSpeech: flushedTranscript,
        candidateLiveAnswer,
        speechTranscript,
        questionElapsedSeconds,
      });

      let turnRes: Awaited<ReturnType<typeof interviewsApi.submitAnswer>> | null = null;
      if (sessionId && currentQuestion) {
        turnRes = await interviewsApi.submitAnswer(sessionId, {
          questionId: currentQuestion.id,
          transcriptText: finalAnswer,
          durationSeconds: durationToPersist,
        });
      }

      coordinator.handleSuccess();
      if (isMountedRef.current) {
        setSubmissionError(null);
      }

      if (currentQuestion) {
        setQuestionAnswer(currentQuestion.id, finalAnswer);
      }

      const entry = createCandidateTranscriptEntry(
        currentQuestion?.id || String(Date.now()),
        finalAnswer
      );
      setTranscriptEntries((prev) => appendTranscriptEntryDedup(prev, entry));

      setCandidateLiveAnswer('');
      resetSpeechTranscript();
      setQuestionElapsedSeconds(0);

      if (turnRes?.nextQuestion) {
        appendOrAdvanceQuestion(turnRes.nextQuestion);
      } else if (turnRes?.interviewShouldComplete) {
        setRoomState('completing');
        await handleViewResults();
      } else if (currentQuestionIndex < questions.length - 1) {
        nextQuestion();
      } else {
        setRoomState('completing');
        await handleViewResults();
      }
    } catch (err) {
      console.error('[InterviewRoom] Error submitting answer:', err);
      const errorMsg =
        err instanceof Error
          ? err.message
          : 'Failed to submit answer. Please check your connection and retry.';
      coordinator.handleFailure(errorMsg);
      if (isMountedRef.current) {
        setSubmissionError(errorMsg);
        setRoomState('awaiting_answer');
      }
    } finally {
      if (isMountedRef.current) {
        setIsSubmittingAnswer(false);
      }
    }
  };

  const handleToggleCamera = () => {
    resetCandidateInactivity();
    const nextCameraOff = !isCameraOff;
    if (candidateStream && candidateStream.getVideoTracks().length > 0) {
      const track = candidateStream.getVideoTracks()[0];
      track.enabled = !nextCameraOff;
    }
    setIsCameraOff(nextCameraOff);

    if (deviceCheckComplete && !isTerminated) {
      if (nextCameraOff) {
        const res = deviceProctoringTrackerRef.current?.recordIntentionalCameraDisable();
        if (res?.isNewViolation) {
          setProctoringViolationCount(res.violationCount);
          setProctoringWarningMessage(res.warningMessage);
        }
      } else {
        if (!candidateStream || candidateStream.getVideoTracks().length === 0) {
          requestCandidateMedia(undefined, undefined, true).catch(() => {});
        }
        deviceProctoringTrackerRef.current?.reEnableCamera();
      }
    }
  };

  const handleQuickAction = (actionText: string) => {
    handleCandidateInput(actionText, 'text');
  };


  const handleConfirmEndInterview = useCallback(async () => {
    stopCandidateMedia();
    handleTerminate('USER_ENDED');
    setShowEndModal(false);
    await attemptExitFullscreen();
  }, [stopCandidateMedia, handleTerminate]);

  const handleReturnToDashboard = () => {
    stopCandidateMedia();
    resetSession();
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    navigate('/dashboard');
  };

  // 1. Pre-Flight Device Check Screen or Interview Initialization
  if (!deviceCheckComplete && !sessionId) {
    if (initStep) {
      return (
        <div className="fixed inset-0 w-[100vw] h-[100dvh] min-h-[100dvh] bg-[#07090e] flex flex-col items-center justify-center p-4 sm:p-6 text-foreground overflow-hidden z-50">
          <InterviewInitOverlay
            step={initStep}
            roleTitle={setupConfig.selectedRoleTitle || 'Mock Interview'}
            error={initError}
            isRetrying={isRetrying}
            onRetry={handleDeviceCheckComplete}
            onCancel={handleDeviceCheckCancel}
          />
        </div>
      );
    }

    return (
      <div className="fixed inset-0 w-[100vw] h-[100dvh] min-h-[100dvh] bg-[#000000] text-foreground overflow-hidden z-50">
        <PreFlightDeviceCheck
          media={media}
          onComplete={handleDeviceCheckComplete}
          onCancel={handleDeviceCheckCancel}
        />
      </div>
    );
  }

  const canonical = toCanonicalState(roomState);

  // 2. Main Live Interview Room Surface
  return (
    <div className="fixed inset-0 w-[100vw] h-[100dvh] min-h-[100dvh] bg-[#000000] text-white flex flex-col justify-between overflow-hidden select-none z-50 font-sans">
      {/* TOP STATUS & NAVIGATION BAR */}
      <InterviewTopBar
        roleTitle={setupConfig.selectedRoleTitle || 'Business Development (Sales)'}
        interviewType={setupConfig.mode === 'resume' ? 'Resume Screening' : 'Mock Interview'}
        elapsedSeconds={elapsedSeconds}
      />

      {/* CENTER INTERVIEW WORKSPACE */}
      <main className="flex-1 min-h-0 px-4 py-2 flex flex-col gap-3 max-w-[1700px] mx-auto w-full">

        {/* BANNER 1: INTRODUCTION STATE */}
        {canonical === 'introduction' && (
          <div className="w-full bg-[#0a0a0a] border border-[#1f1f1f] rounded-xl p-3 sm:p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 shrink-0">
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/80 font-mono text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles className="w-3 h-3 text-white/50" />
                  <span>Introduction</span>
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/55 font-mono text-[11px] uppercase">
                  {setupConfig.selectedRoleTitle || 'Software Engineer'}
                </span>
                {isTtsSpeaking && (
                  <span className="px-2 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/60 font-mono text-[10px] flex items-center gap-1">
                    <Volume2 className="w-3 h-3" />
                    <span>Ira is Speaking</span>
                  </span>
                )}
                {activeProvider === 'browser-fallback' && (
                  <span
                    className="px-2 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/55 font-mono text-[10px] flex items-center gap-1"
                    title="Using browser speech synthesis fallback"
                  >
                    <Info className="w-3 h-3" />
                    <span>System Voice Fallback</span>
                  </span>
                )}
              </div>
              <p className="text-white/80 text-sm leading-relaxed">
                Welcome to your interview. Ira is introducing the session format and guidelines. You
                can speak or type throughout.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0 self-end md:self-center">
              <button
                type="button"
                onClick={handleSkipIntroduction}
                className="h-9 px-4 rounded-lg bg-white hover:bg-white/90 text-black font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Explicitly skip the candidate introduction and begin Question 1"
              >
                <span>Skip Introduction</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* BANNER 2: AWAITING READINESS STATE */}
        {canonical === 'awaiting_readiness' && (
          <div className="w-full bg-[#0a0a0a] border border-[#1f1f1f] rounded-xl p-3 sm:p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 shrink-0">
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/80 font-mono text-[11px] font-semibold uppercase tracking-wider">
                  Ready to Begin?
                </span>
                {isSpeechListening && (
                  <span className="px-2 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/60 font-mono text-[10px] flex items-center gap-1">
                    <Mic className="w-3 h-3" />
                    <span>Listening for "I'm ready"</span>
                  </span>
                )}
              </div>
              <p className="text-white/80 text-sm leading-relaxed">
                Say <span className="text-white font-semibold font-mono">"I'm ready"</span>, type{' '}
                <span className="text-white font-semibold font-mono">"ready"</span> in chat, or
                click the button to start Question 1.
              </p>
              {candidateLiveAnswer && (
                <div className="pt-1 text-[11px] text-white/50 font-sans italic line-clamp-1">
                  <span className="font-semibold text-white/70 not-italic mr-1">Heard:</span>
                  {candidateLiveAnswer}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0 self-end md:self-center">
              <button
                type="button"
                onClick={handleConfirmReadiness}
                className="h-9 px-4 rounded-lg bg-white hover:bg-white/90 text-black font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start Question 1</span>
              </button>
            </div>
          </div>
        )}

        {/* BANNER 3: PAUSED STATE */}
        {canonical === 'paused' && (
          <div className="w-full bg-[#0a0a0a] border border-[#1f1f1f] rounded-xl p-3 sm:p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 shrink-0">
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/80 font-mono text-[11px] font-semibold uppercase tracking-wider">
                  Interview Paused
                </span>
              </div>
              <p className="text-white/80 text-sm leading-relaxed">
                The interview is paused. Your question and answers are preserved. Say{' '}
                <span className="text-white font-mono font-semibold">"resume"</span>, type{' '}
                <span className="text-white font-mono font-semibold">"resume"</span>, or click
                the button to continue.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0 self-end md:self-center">
              <button
                type="button"
                onClick={handleResumeInterview}
                className="h-9 px-4 rounded-lg bg-white hover:bg-white/90 text-black font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Resume Interview</span>
              </button>
            </div>
          </div>
        )}

        {/* BANNER 4: ACTIVE QUESTION BANNER */}
        {canonical !== 'introduction' &&
          canonical !== 'awaiting_readiness' &&
          canonical !== 'paused' &&
          currentQuestion && (
            <div className="w-full bg-[#0a0a0a] border border-[#1f1f1f] rounded-xl p-3 sm:p-4 flex flex-col gap-2 shrink-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/80 font-mono text-[11px] font-semibold uppercase tracking-wider">
                  Question {currentQuestionIndex + 1} of {questions.length}
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/55 font-mono text-[11px] uppercase">
                  {currentQuestion.category}
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/55 font-mono text-[11px] uppercase">
                  {currentQuestion.difficulty}
                </span>
                {isSpeechListening && (
                  <span className="px-2 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/60 font-mono text-[10px] flex items-center gap-1">
                    <Mic className="w-3 h-3" />
                    <span>Listening</span>
                  </span>
                )}
                {activeProvider === 'browser-fallback' && (
                  <span
                    className="px-2 py-0.5 rounded-full bg-[#141414] border border-[#262626] text-white/55 font-mono text-[10px] flex items-center gap-1"
                    title="Using browser speech synthesis fallback"
                  >
                    <Info className="w-3 h-3" />
                    <span>System Voice</span>
                  </span>
                )}
              </div>
              <p className="text-white text-sm leading-relaxed">{currentQuestion.text}</p>
            </div>
          )}

        {/* TOP ROW: Video Feeds (Interviewer on Left, Candidate on Right) */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 flex-[1.3] min-h-0">
          <AIInterviewer
            state={roomState}
            audioLevel={ttsAudioLevel}
            isSpeaking={isTtsSpeaking}
            interviewerName="Interviewer (IRA)"
          />

          <CandidateCamera
            videoRef={candidateVideoRef}
            stream={candidateStream}
            isCameraOff={isCameraOff}
            isMicMuted={isMicMuted}
            faceCount={inInterviewFaceCount}
            faceWarningMessage={inInterviewFaceWarning}
            candidateName="You"
          />
        </div>

        {/* BOTTOM ROW: Unified Conversation Panel */}
        <div className="flex-1 min-h-0">
          <ConversationPanel
            entries={transcriptEntries}
            draft={candidateLiveAnswer}
            onDraftChange={setCandidateLiveAnswer}
            onQuickAction={handleQuickAction}
            onSubmit={handleNextQuestion}
            onReplay={handleReplayQuestion}
            onSkip={handleSkipQuestion}
            currentState={roomState}
            submitLabel={
              currentQuestionIndex < questions.length - 1 ? 'Submit & Next' : 'Submit & Continue'
            }
            isSubmitting={isSubmittingAnswer}
            submissionError={submissionError}
            disabled={isSubmittingAnswer}
            isTtsBusy={isTtsBusy}
          />
        </div>
      </main>

      {/* BOTTOM CONTROLS BAR WITH CENTER VOICE ORB */}
      <InterviewBottomControls
        isMicMuted={isMicMuted}
        isCameraOff={isCameraOff}
        roomState={roomState}
        audioLevel={isTtsSpeaking ? ttsAudioLevel : !isMicMuted ? candidateAudioLevel : 0}
        isSpeaking={isTtsSpeaking}
        isCandidateSpeaking={!isTtsSpeaking && !isMicMuted && candidateAudioLevel > 6}
        onToggleMic={handleToggleMic}
        onToggleCamera={handleToggleCamera}
        onTogglePause={canonical === 'paused' ? handleResumeInterview : handlePauseInterview}
        onEndSession={() => setShowEndModal(true)}
      />

      {/* BOTTOM PROCTORING FOOTER */}
      <ProctoringFooter />

      {/* CENTRAL PROCTORING MANAGER (INACTIVITY, DEVICE WARNINGS, TERMINATION) */}
      <ProctoringManager
        sessionId={sessionId}
        isTerminated={isTerminated}
        terminationReason={terminationReason}
        warningLevel={warningLevel}
        violationCount={proctoringViolationCount}
        warningMessage={proctoringWarningMessage}
        isCameraOff={isCameraOff}
        isMicMuted={isMicMuted}
        onAcknowledgeWarning={() => {
          deviceProctoringTrackerRef.current?.acknowledgeWarning();
          setProctoringWarningMessage(null);
        }}
        onResetInactivity={resetCandidateInactivity}
        onReturnToDashboard={handleReturnToDashboard}
        onViewResults={handleViewResults}
      />

      {/* MEDIA RECOVERY WARNING OVERLAY */}
      <AnimatePresence>
        {isMediaPaused && !isTerminated && (
          <div className="fixed inset-0 z-40 bg-black/80 flex items-center justify-center p-4 select-none pointer-events-none">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-md p-6 rounded-2xl bg-[#0a0a0a] border border-amber-500/30 text-white space-y-4 text-left pointer-events-auto"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3 text-amber-400">
                  <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30">
                    <ShieldAlert className="w-5 h-5 text-amber-400" />
                  </div>
                  <h3 className="font-stardom text-base uppercase font-bold tracking-tight">
                    Interview Paused
                  </h3>
                </div>

                <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-[11px] font-bold uppercase tracking-wider">
                  Warning {mediaWarningCount} of 2
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-200 leading-relaxed">
                <p className="font-medium text-xs text-amber-100">
                  {mediaPauseMessage ||
                    'Enable your required camera and microphone to resume the interview.'}
                </p>
                <p className="text-[11px] opacity-80 mt-1.5 font-sans">
                  The interview will automatically resume as soon as your device stream is restored.
                  Re-enable device controls in the bottom bar or browser settings.
                </p>
              </div>

              <div className="pt-1 flex items-center gap-2 text-[11px] font-mono text-white/50">
                <div className="w-2 h-2 rounded-full bg-amber-400" />
                <span>Monitoring live MediaStreamTrack state...</span>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* END SESSION CONFIRMATION MODAL */}
      <AnimatePresence>
        {showEndModal && (
          <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-md p-6 rounded-2xl bg-[#0a0a0a] border border-[#1f1f1f] text-white space-y-4"
            >
              <div className="flex items-center gap-3 text-rose-400">
                <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/20">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <h3 className="font-stardom text-base uppercase font-bold tracking-tight">
                  {END_INTERVIEW_CONFIRMATION.title}
                </h3>
              </div>

              <p className="text-xs text-white/70 leading-relaxed">
                {END_INTERVIEW_CONFIRMATION.message}
              </p>

              <div className="pt-2 flex items-center justify-end gap-3 font-mono text-xs">
                <button
                  type="button"
                  onClick={handleCancelEndModal}
                  className="px-4 py-2 rounded-xl border border-white/10 hover:bg-white/5 text-white/70 hover:text-white transition-colors cursor-pointer"
                >
                  {END_INTERVIEW_CONFIRMATION.continueButton}
                </button>
                <button
                  type="button"
                  onClick={handleConfirmEndInterview}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold tracking-wider uppercase transition-colors cursor-pointer"
                >
                  {END_INTERVIEW_CONFIRMATION.confirmButton}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>


    </div>
  );
}
