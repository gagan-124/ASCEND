import { useState, useEffect, useRef, useCallback } from 'react';
import { interviewsApi } from '@/services/api/interviews';
import type { InterviewState } from '@/config/interviewConfig';
import type { TerminationReason } from '@/types/interview';
import type { FaceValidationState } from './useFaceDetection';

export interface UseProctoringOptions {
  sessionId: string | null;
  currentState: InterviewState;
  candidateSpeaking?: boolean;
  stream?: MediaStream | null;
  faceState?: FaceValidationState;
  /**
   * Whether strict media proctoring (e.g. enterprise proctored exam) is enabled.
   * Default: false for normal ASCEND interviews. Camera and facial analysis
   * are never required or used to terminate normal interviews.
   */
  enableStrictProctoring?: boolean;
  onTerminated?: (reason: TerminationReason) => void;
  /**
   * Configurable inactivity check interval in milliseconds.
   * Default: 180,000 ms (3 minutes)
   * Dev testing override example: 10,000 ms (10 seconds)
   */
  inactivityIntervalMs?: number;
}

export function useProctoring({
  sessionId,
  currentState,
  candidateSpeaking = false,
  stream = null,
  enableStrictProctoring = false,
  onTerminated,
  inactivityIntervalMs = 180000, // 3 minutes production default
}: UseProctoringOptions) {
  const [warningLevel, setWarningLevel] = useState<0 | 1 | 2>(0);
  const [terminationReason, setTerminationReason] = useState<TerminationReason | null>(null);
  const [isTerminated, setIsTerminated] = useState(false);

  // Media Proctoring State
  const [mediaWarningCount] = useState<number>(0);
  const [isMediaPaused, setIsMediaPaused] = useState<boolean>(false);
  const [mediaPauseMessage, setMediaPauseMessage] = useState<string>('');

  const lastCandidateActivityRef = useRef<number>(Date.now());
  const terminationInProgressRef = useRef<boolean>(false);

  const isActiveSession = Boolean(
    sessionId &&
      currentState !== 'SETUP' &&
      currentState !== 'COMPLETE' &&
      currentState !== 'completed' &&
      currentState !== 'TERMINATED' &&
      currentState !== 'cancelled'
  );

  // Idempotent Termination Handler
  const handleTerminate = useCallback(
    async (reason: TerminationReason, useKeepalive = false) => {
      if (terminationInProgressRef.current || isTerminated) return;
      terminationInProgressRef.current = true;

      setIsTerminated(true);
      setTerminationReason(reason);
      setWarningLevel(0);
      setIsMediaPaused(false);

      if (sessionId) {
        try {
          await interviewsApi.terminateSession(sessionId, reason, useKeepalive);
        } catch (err) {
          console.error('Failed to terminate session on backend:', err);
        }
      }

      if (onTerminated) {
        onTerminated(reason);
      }
    },
    [sessionId, isTerminated, onTerminated]
  );

  // Reset Candidate Inactivity Timer (Only invoked by candidate VAD or candidate UI clicks)
  const resetCandidateInactivity = useCallback(() => {
    lastCandidateActivityRef.current = Date.now();
    setWarningLevel(0);
  }, []);

  // Monitor Candidate Mic VAD Activity (Candidate Speaking resets timer)
  useEffect(() => {
    if (candidateSpeaking && isActiveSession && currentState !== 'MEDIA_PAUSED' && !isMediaPaused) {
      resetCandidateInactivity();
    }
  }, [candidateSpeaking, isActiveSession, currentState, isMediaPaused, resetCandidateInactivity]);

  // 1. Session Persistence & Page Refresh Handling
  useEffect(() => {
    if (!isActiveSession || !sessionId) return;

    const handleBeforeUnload = () => {
      // Retain active session in sessionStorage so reloads re-hydrate cleanly
      sessionStorage.setItem('ascend_active_session_id', sessionId);
    };

    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isActiveSession, sessionId]);

  // 2. Tab Switch / Page Visibility Listener (Strict proctoring only)
  useEffect(() => {
    if (!isActiveSession || !sessionId || !enableStrictProctoring) return;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        // Candidate navigated away / switched tabs while interview is active in strict mode
        handleTerminate('TAB_SWITCH');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isActiveSession, sessionId, enableStrictProctoring, handleTerminate]);

  // 3. Media Proctoring Monitor
  // Normal ASCEND interviews do not require facial analysis or camera-dependent termination.
  // Camera toggles, disconnections, missing webcams, or face variations MUST NEVER terminate the interview with MEDIA_FAILURE.
  useEffect(() => {
    if (!isActiveSession || isTerminated || !enableStrictProctoring) {
      if (isMediaPaused) {
        setIsMediaPaused(false);
        setMediaPauseMessage('');
      }
      return;
    }

    const checkMediaTracks = () => {
      if (!stream) return;

      const audioTrack = stream.getAudioTracks()[0];
      // Only notify if microphone hardware was completely unplugged during an active strict session
      const isMicMissing = Boolean(!audioTrack || audioTrack.readyState === 'ended');

      if (isMicMissing) {
        setMediaPauseMessage('Microphone disconnected. Please reconnect your microphone to continue.');
        setIsMediaPaused(true);
      } else if (isMediaPaused) {
        setIsMediaPaused(false);
        setMediaPauseMessage('');
      }
    };

    checkMediaTracks();
    const interval = setInterval(checkMediaTracks, 1000);

    return () => clearInterval(interval);
  }, [stream, isActiveSession, isTerminated, enableStrictProctoring, isMediaPaused]);

  // 4. Candidate Inactivity Monitor (3-Stage Sequence; Suspended during MEDIA_PAUSED)
  useEffect(() => {
    if (!isActiveSession || currentState === 'MEDIA_PAUSED' || isMediaPaused) {
      setWarningLevel(0);
      return;
    }

    lastCandidateActivityRef.current = Date.now();

    const interval = setInterval(() => {
      const elapsed = Date.now() - lastCandidateActivityRef.current;

      if (elapsed >= inactivityIntervalMs * 3) {
        // 3rd Violation: Terminate
        clearInterval(interval);
        handleTerminate('INACTIVITY');
      } else if (elapsed >= inactivityIntervalMs * 2) {
        // 2nd Violation: Warning 2
        setWarningLevel(2);
      } else if (elapsed >= inactivityIntervalMs) {
        // 1st Violation: Warning 1
        setWarningLevel(1);
      }
    }, 1000);

    return () => {
      clearInterval(interval);
    };
  }, [isActiveSession, currentState, isMediaPaused, inactivityIntervalMs, handleTerminate]);

  return {
    isTerminated,
    terminationReason,
    warningLevel,
    mediaWarningCount,
    isMediaPaused,
    mediaPauseMessage,
    resetCandidateInactivity,
    handleTerminate,
  };
}
