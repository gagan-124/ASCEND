import type { CanonicalInterviewState, LegacyInterviewState, InterviewState } from '@/config/interviewConfig';

export const VALID_TRANSITIONS: Record<CanonicalInterviewState, readonly CanonicalInterviewState[]> = {
  initializing: ['introduction', 'error', 'cancelled'],
  introduction: ['awaiting_readiness', 'paused', 'cancelled', 'error'],
  awaiting_readiness: ['asking_question', 'awaiting_readiness', 'paused', 'cancelled', 'error'],
  asking_question: ['awaiting_answer', 'paused', 'cancelled', 'error'],
  awaiting_answer: ['processing_answer', 'follow_up', 'asking_question', 'paused', 'cancelled', 'error'],
  processing_answer: ['asking_question', 'follow_up', 'completing', 'awaiting_answer', 'error', 'cancelled'],
  follow_up: ['awaiting_answer', 'asking_question', 'paused', 'cancelled', 'error'],
  paused: ['resuming', 'cancelled', 'error'],
  resuming: [
    'introduction',
    'awaiting_readiness',
    'asking_question',
    'awaiting_answer',
    'follow_up',
    'paused',
    'error',
  ],
  completing: ['completed', 'error', 'cancelled'],
  completed: [],
  cancelled: [],
  error: [
    'initializing',
    'introduction',
    'awaiting_readiness',
    'asking_question',
    'awaiting_answer',
    'cancelled',
  ],
};

/**
 * Normalizes any InterviewState (legacy or canonical) into its canonical representation.
 */
export function toCanonicalState(state: InterviewState): CanonicalInterviewState {
  switch (state) {
    case 'SETUP':
    case 'initializing':
      return 'initializing';
    case 'introduction':
      return 'introduction';
    case 'READY':
    case 'awaiting_readiness':
      return 'awaiting_readiness';
    case 'QUESTION':
    case 'asking_question':
      return 'asking_question';
    case 'LISTENING':
    case 'awaiting_answer':
      return 'awaiting_answer';
    case 'EVALUATING':
    case 'processing_answer':
      return 'processing_answer';
    case 'FOLLOW_UP':
    case 'follow_up':
      return 'follow_up';
    case 'PAUSED':
    case 'MEDIA_PAUSED':
    case 'paused':
      return 'paused';
    case 'resuming':
      return 'resuming';
    case 'NEXT_QUESTION':
    case 'completing':
      return 'completing';
    case 'COMPLETE':
    case 'completed':
      return 'completed';
    case 'TERMINATED':
    case 'INVALID_CHEATING':
    case 'cancelled':
      return 'cancelled';
    case 'RECONNECTING':
    case 'SILENCE_WARNING':
    case 'SESSION_EXPIRED':
    case 'error':
      return 'error';
    default:
      return 'initializing';
  }
}

/**
 * Maps a canonical state back to its legacy counterpart for compatibility with legacy UI widgets.
 */
export function toLegacyState(state: InterviewState): LegacyInterviewState {
  const canonical = toCanonicalState(state);
  switch (canonical) {
    case 'initializing':
      return 'SETUP';
    case 'introduction':
      return 'QUESTION';
    case 'awaiting_readiness':
      return 'READY';
    case 'asking_question':
      return 'QUESTION';
    case 'awaiting_answer':
      return 'LISTENING';
    case 'processing_answer':
      return 'EVALUATING';
    case 'follow_up':
      return 'FOLLOW_UP';
    case 'paused':
      return 'PAUSED';
    case 'resuming':
      return 'QUESTION';
    case 'completing':
      return 'NEXT_QUESTION';
    case 'completed':
      return 'COMPLETE';
    case 'cancelled':
      return 'TERMINATED';
    case 'error':
      return 'RECONNECTING';
  }
}

/**
 * Validates whether transitioning from one state to another is permitted by the state machine.
 */
export function canTransition(from: InterviewState, to: InterviewState): boolean {
  const cFrom = toCanonicalState(from);
  const cTo = toCanonicalState(to);
  if (cFrom === cTo) return true; // Idempotent same-state is safe
  const allowed = VALID_TRANSITIONS[cFrom];
  return Boolean(allowed && allowed.includes(cTo));
}

/**
 * Returns human-readable UI status text for the current interview state.
 */
export function getInterviewStateLabel(state: InterviewState): string {
  const canonical = toCanonicalState(state);
  switch (canonical) {
    case 'initializing':
      return 'Initializing Interview';
    case 'introduction':
      return 'Ira is Introducing the Interview';
    case 'awaiting_readiness':
      return 'Waiting for You to Begin';
    case 'asking_question':
      return 'Ira is Asking the Question';
    case 'awaiting_answer':
      return 'Listening to Your Answer';
    case 'processing_answer':
      return 'Processing Your Answer';
    case 'follow_up':
      return 'Ira is Responding';
    case 'paused':
      return 'Interview Paused';
    case 'resuming':
      return 'Resuming Interview';
    case 'completing':
      return 'Concluding Interview';
    case 'completed':
      return 'Interview Completed';
    case 'cancelled':
      return 'Interview Ended';
    case 'error':
      return 'Connection Issue';
  }
}

/**
 * Indicates whether candidate verbal/text input is expected in this state.
 */
export function isCandidateInputExpected(state: InterviewState): boolean {
  const canonical = toCanonicalState(state);
  return (
    canonical === 'introduction' ||
    canonical === 'awaiting_readiness' ||
    canonical === 'awaiting_answer' ||
    canonical === 'paused' ||
    canonical === 'follow_up'
  );
}

/**
 * Authoritative, pure Interview State Machine coordinator.
 */
export class InterviewStateMachine {
  private current: CanonicalInterviewState;
  private previousActiveState: CanonicalInterviewState = 'awaiting_readiness';
  private transitionHistory: Array<{ from: CanonicalInterviewState; to: CanonicalInterviewState; timestamp: number }> = [];
  private onStateChange?: (newState: CanonicalInterviewState, prevState: CanonicalInterviewState) => void;

  constructor(
    initialState: InterviewState = 'initializing',
    onStateChange?: (newState: CanonicalInterviewState, prevState: CanonicalInterviewState) => void
  ) {
    this.current = toCanonicalState(initialState);
    this.onStateChange = onStateChange;
  }

  getState(): CanonicalInterviewState {
    return this.current;
  }

  getPreviousActiveState(): CanonicalInterviewState {
    return this.previousActiveState;
  }

  getHistory() {
    return [...this.transitionHistory];
  }

  transition(target: InterviewState): boolean {
    const canonicalTarget = toCanonicalState(target);
    if (this.current === canonicalTarget) {
      return true;
    }

    if (!canTransition(this.current, canonicalTarget)) {
      console.warn(
        `[InterviewStateMachine] Invalid transition rejected: ${this.current} -> ${canonicalTarget}`
      );
      return false;
    }

    const prev = this.current;
    if (canonicalTarget === 'paused' && prev !== 'paused' && prev !== 'resuming') {
      this.previousActiveState = prev;
    }

    this.current = canonicalTarget;
    this.transitionHistory.push({ from: prev, to: canonicalTarget, timestamp: Date.now() });
    this.onStateChange?.(canonicalTarget, prev);
    return true;
  }

  reset(state: InterviewState = 'initializing') {
    this.current = toCanonicalState(state);
    this.previousActiveState = 'awaiting_readiness';
    this.transitionHistory = [];
  }
}

