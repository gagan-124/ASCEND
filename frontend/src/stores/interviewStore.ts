import { create } from 'zustand';
import type { InterviewState } from '@/config/interviewConfig';
import type { Question } from '@/types/question';
import type { ParsedResume, CandidateIntelligence } from '@/types/resume';

export interface InterviewSetupConfig {
  mode: 'role' | 'resume' | null;
  selectedField?: string | null;
  selectedRoleId?: string | null;
  selectedRoleTitle: string;
  roleConfirmed?: boolean;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  experienceLevel: 'Entry' | 'Mid' | 'Senior' | 'Lead';
  focusArea: 'Comprehensive' | 'Technical' | 'Behavioral' | 'System Design';
  resumeFileName: string | null;
  resumeId: string | null;
  parsedResume?: ParsedResume | null;
  candidateIntelligence?: CandidateIntelligence | null;
  jobDescription: string | null;
}

interface InterviewSessionState {
  sessionId: string | null;
  currentState: InterviewState;
  questions: Question[];
  currentQuestionIndex: number;
  setupConfig: InterviewSetupConfig;
  setSetupConfig: (config: Partial<InterviewSetupConfig>) => void;
  setSession: (id: string, questions: Question[], startIndex?: number) => void;
  setState: (state: InterviewState) => void;
  nextQuestion: () => void;
  appendOrAdvanceQuestion: (nextQuestion: Question) => void;
  setQuestionAnswer: (questionId: string, answer: string) => void;
  resetSession: () => void;
}

const initialSetupConfig: InterviewSetupConfig = {
  mode: null,
  selectedField: null,
  selectedRoleId: null,
  selectedRoleTitle: 'SOFTWARE ENGINEER',
  roleConfirmed: false,
  difficulty: 'Medium',
  experienceLevel: 'Mid',
  focusArea: 'Comprehensive',
  resumeFileName: null,
  resumeId: null,
  parsedResume: null,
  candidateIntelligence: null,
  jobDescription: null,
};

const SESSION_STORAGE_KEY = 'ascend_active_session_id';

function getInitialSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return sessionStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export const useInterviewStore = create<InterviewSessionState>((set) => ({
  sessionId: getInitialSessionId(),
  currentState: 'SETUP',
  questions: [],
  currentQuestionIndex: 0,
  setupConfig: initialSetupConfig,
  setSetupConfig: (config) =>
    set((state) => ({ setupConfig: { ...state.setupConfig, ...config } })),
  setSession: (id, questions, startIndex = 0) => {
    try {
      sessionStorage.setItem(SESSION_STORAGE_KEY, id);
    } catch {
      // Safe ignore
    }
    const safeIndex =
      questions.length > 0 ? Math.max(0, Math.min(startIndex, questions.length - 1)) : 0;
    set({ sessionId: id, questions, currentQuestionIndex: safeIndex, currentState: 'READY' });
  },
  setState: (currentState) => set({ currentState }),
  nextQuestion: () => set((state) => ({ currentQuestionIndex: Math.min(state.currentQuestionIndex + 1, state.questions.length - 1) })),
  appendOrAdvanceQuestion: (nextQ) =>
    set((state) => {
      const existingIdx = state.questions.findIndex((q) => q.id === nextQ.id);
      if (existingIdx !== -1) {
        return { currentQuestionIndex: existingIdx };
      }
      const updated = [...state.questions, nextQ];
      return {
        questions: updated,
        currentQuestionIndex: updated.length - 1,
      };
    }),
  setQuestionAnswer: (questionId, answer) =>
    set((state) => ({
      questions: state.questions.map((q) =>
        q.id === questionId ? { ...q, candidateResponse: answer } : q
      ),
    })),
  resetSession: () => {
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Safe ignore
    }
    set({ sessionId: null, currentState: 'SETUP', questions: [], currentQuestionIndex: 0, setupConfig: initialSetupConfig });
  },
}));

