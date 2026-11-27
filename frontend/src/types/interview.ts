import type { InterviewState } from '@/config/interviewConfig';
import type { Question } from './question';
import type { ParsedResume, CandidateIntelligence } from './resume';

export type TerminationReason =
  | 'PAGE_RELOAD'
  | 'TAB_SWITCH'
  | 'FULLSCREEN_EXIT'
  | 'INACTIVITY'
  | 'USER_ENDED'
  | 'MEDIA_FAILURE'
  | 'SESSION_EXPIRED'
  | 'PROCTORING_LIMIT_EXCEEDED';

export interface InterviewSession {
  id: string;
  userId: string;
  roleTitle: string;
  experienceLevel: string;
  currentState: InterviewState;
  questions: Question[];
  currentQuestionIndex: number;
  startedAt: string;
  endedAt?: string;
  terminationReason?: TerminationReason;
  generationMetadata?: Record<string, unknown>;
}

export interface CreateInterviewPayload {
  mode: 'role' | 'resume';
  roleTitle: string;
  roleDescription?: string;
  experienceLevel: string;
  selectedRoleId?: string;
  selectedField?: string;
  difficulty?: string;
  focusArea?: string;
  focusTopics?: string[];
  skills?: string[];
  jobDescription?: string;
  resumeId?: string;
  parsedResume?: ParsedResume | null;
  candidateIntelligence?: CandidateIntelligence | null;
  previousQuestions?: string[];
  interviewId?: string;
}

export interface SubmitAnswerPayload {
  questionId: string;
  transcriptText: string;
  durationSeconds: number;
}

export interface SubmitInterviewTurnResponse {
  evaluation: {
    score: number;
    status: string;
    short_feedback: string;
    strengths: string[];
    gaps: string[];
    metric_scores?: Record<string, number>;
  };
  decision: {
    action: 'FOLLOW_UP' | 'NEXT_QUESTION' | 'CHANGE_TOPIC' | 'END_INTERVIEW';
    overridden: boolean;
    reason: string;
    interviewShouldComplete: boolean;
  };
  nextQuestion: (Question & { isFollowUp?: boolean; questionNumber?: number }) | null;
  interviewShouldComplete: boolean;
  cached: boolean;
  progress: {
    currentMainQuestionNumber: number;
    maxQuestions: number;
    currentFollowUpCount: number;
    maxFollowUpsPerQuestion: number;
    elapsedMinutes: number;
    durationMinutes: number;
  };
}
