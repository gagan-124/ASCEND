/**
 * Centralized, dependency-free Interview Orchestrator for ASCEND.
 * Coordinates question generation, live answer evaluation, adaptive follow-up limits,
 * interview duration/termination rules, and final evaluation behind clean store & AI boundaries.
 */

import { type AIProvider, type NormalizedAIError } from "./aiProvider.ts";
import {
  GEMINI_SCHEMAS,
  validateGeneratedQuestions,
  validateTurnEvaluation,
  validateFinalEvaluation,
  type GeneratedQuestionItem,
  type TurnEvaluation,
  type TurnEvaluationPayload,
  type FinalEvaluationPayload,
} from "./validators.ts";
import {
  validateAndSanitizeGenerationInput,
  buildInterviewGenerationPrompt,
  isNearDuplicateQuestion,
  type ValidatedInterviewInput,
} from "../generate-interview-questions/promptBuilder.ts";

export interface InterviewSessionRecord {
  id: string;
  user_id: string;
  role: string;
  interview_type: "role" | "resume";
  experience_level: string;
  difficulty: "easy" | "medium" | "hard";
  status: string;
  started_at: string;
  overall_score?: number | null;
  ai_summary?: string | null;
  general_performance?: Record<string, unknown> | null;
  role_specific_metrics?: unknown[] | null;
}

export interface InterviewQuestionRecord {
  id: string;
  interview_id: string;
  question_number: number;
  question: string;
  category: "technical" | "system_design" | "behavioral";
  difficulty: "easy" | "medium" | "hard";
  time_limit_seconds: number;
  candidate_response?: string | null;
  score?: number | null;
  status?: string | null;
  short_feedback?: string | null;
  metric_scores?: Record<string, unknown> | null;
}

export interface CreateInterviewSessionRecord {
  id?: string;
  user_id: string;
  title: string;
  role: string;
  interview_type: "role" | "resume";
  experience_level: string;
  difficulty: "easy" | "medium" | "hard";
  status: "in_progress";
  started_at: string;
  general_performance: Record<string, unknown>;
}

export interface InsertInterviewQuestionRecord {
  interview_id: string;
  question_number: number;
  question: string;
  category: "technical" | "system_design" | "behavioral";
  difficulty: "easy" | "medium" | "hard";
  time_limit_seconds: number;
  metric_scores: Record<string, unknown>;
}

export type AnswerPersistenceResult =
  | { status: "persisted" }
  | { status: "already_persisted_same" }
  | { status: "conflict" };

export interface InterviewProfileLimits {
  durationMinutes: number;
  maxQuestions: number;
  allowFollowUps: boolean;
}

export interface InterviewStore {
  getProfileLimits?(userId: string): Promise<InterviewProfileLimits>;
  getInterviewById(interviewId: string): Promise<InterviewSessionRecord | null>;
  getSessionQuestions(interviewId: string): Promise<InterviewQuestionRecord[]>;
  getRecentEmptyInProgressInterview(userId: string, sinceIso: string): Promise<InterviewSessionRecord | null>;
  getPastQuestionsForRole(
    userId: string,
    role: string,
    excludeInterviewId: string | null,
    limit: number
  ): Promise<string[]>;
  createInterviewSession(payload: CreateInterviewSessionRecord): Promise<InterviewSessionRecord>;
  updateInterviewMetadata(interviewId: string, generalPerformance: Record<string, unknown>): Promise<void>;
  insertInterviewQuestions(
    rows: InsertInterviewQuestionRecord[]
  ): Promise<{ inserted: InterviewQuestionRecord[]; duplicateConflict: boolean }>;
  insertNextQuestionIfAbsent(
    row: InsertInterviewQuestionRecord
  ): Promise<InterviewQuestionRecord | null>;
  deleteInterviewSession(interviewId: string): Promise<void>;
  saveCandidateAnswerFirst(
    questionId: string,
    candidateResponse: string
  ): Promise<AnswerPersistenceResult>;
  saveTurnEvaluation(
    questionId: string,
    evaluation: TurnEvaluation,
    metricScores: Record<string, unknown>
  ): Promise<void>;
  saveFinalEvaluation(
    interviewId: string,
    finalEval: FinalEvaluationPayload,
    existingGeneralPerformance?: Record<string, unknown> | null
  ): Promise<{ updated: boolean }>;
}

export interface OrchestratorError {
  httpStatus: number;
  error: string;
  message: string;
  details?: string;
  retryAfterSeconds?: number;
}

export type OrchestratorResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: OrchestratorError };

export interface SessionResponsePayload {
  session: {
    id: string;
    userId: string;
    roleTitle: string;
    experienceLevel: string;
    difficulty: string;
    currentState: "READY";
    startedAt: string;
    currentQuestionIndex: number;
    generationMetadata?: Record<string, unknown>;
    questions: Array<{
      id: string;
      text: string;
      category: string;
      difficulty: string;
      timeLimitSeconds: number;
    }>;
  };
}

export interface TurnLimitsInput {
  startedAtIso: string;
  durationMinutes: number;
  maxQuestions: number;
  currentMainQuestionNumber: number;
  allowFollowUps: boolean;
  currentFollowUpCount: number;
  maxFollowUpsPerQuestion?: number;
  nowMs?: number;
}

export interface TurnDecisionResult {
  action: "FOLLOW_UP" | "NEXT_QUESTION" | "CHANGE_TOPIC" | "END_INTERVIEW";
  overridden: boolean;
  reason: string;
  interviewShouldComplete: boolean;
}

export interface AdaptiveNextQuestion {
  id: string;
  text: string;
  category: "technical" | "system_design" | "behavioral";
  difficulty: "easy" | "medium" | "hard";
  timeLimitSeconds: number;
  isFollowUp: boolean;
  questionNumber: number;
}

export interface TurnProgressInfo {
  currentMainQuestionNumber: number;
  maxQuestions: number;
  currentFollowUpCount: number;
  maxFollowUpsPerQuestion: number;
  elapsedMinutes: number;
  durationMinutes: number;
}

export interface SubmitInterviewTurnResponse {
  evaluation: TurnEvaluationPayload["evaluation"];
  decision: TurnDecisionResult;
  nextQuestion: AdaptiveNextQuestion | null;
  interviewShouldComplete: boolean;
  cached: boolean;
  progress: TurnProgressInfo;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InterviewOrchestrator {
  private readonly aiProvider: AIProvider;
  private readonly store: InterviewStore;
  private readonly now: () => number;
  private readonly inFlightKeys = new Set<string>();

  constructor(options: { aiProvider: AIProvider; store: InterviewStore; now?: () => number }) {
    this.aiProvider = options.aiProvider;
    this.store = options.store;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Maps normalized AI provider errors to safe, actionable HTTP error contracts.
   * Never exposes API keys or raw sensitive payloads.
   */
  public mapAIErrorToHttp(err?: NormalizedAIError): OrchestratorError {
    if (!err) {
      return {
        httpStatus: 503,
        error: "AI_GENERATION_FAILED",
        message: "AI interviewer service is currently unavailable. Please try again.",
      };
    }

    switch (err.code) {
      case "AUTH_ERROR":
        return {
          httpStatus: 502,
          error: "AI_AUTH_ERROR",
          message: "AI service authentication error. Please verify API configuration.",
          details: err.message,
        };
      case "BAD_REQUEST":
        return {
          httpStatus: 400,
          error: "BAD_REQUEST",
          message: "Invalid generation request parameters.",
          details: err.message,
        };
      case "DAILY_QUOTA_EXHAUSTED":
        return {
          httpStatus: 429,
          error: "AI_DAILY_QUOTA_EXHAUSTED",
          message:
            "The AI service daily request limit has been reached. Please try again later or verify API quota.",
          details: err.message,
          retryAfterSeconds: err.retryAfterSeconds,
        };
      case "RATE_LIMITED":
        return {
          httpStatus: 429,
          error: "AI_RATE_LIMITED",
          message:
            "The AI interviewer service is currently experiencing high demand. Please wait a moment and retry.",
          details: err.message,
          retryAfterSeconds: err.retryAfterSeconds,
        };
      case "TIMEOUT":
        return {
          httpStatus: 504,
          error: "AI_GENERATION_TIMEOUT",
          message:
            "AI interviewer request timed out. Please click 'Retry Initialization' to reconnect.",
          details: err.message,
        };
      case "MALFORMED_RESPONSE":
      case "VALIDATION_ERROR":
        return {
          httpStatus: 502,
          error: "AI_INVALID_RESPONSE",
          message: "AI interviewer returned an invalid response structure. Please retry.",
          details: err.message,
        };
      default:
        return {
          httpStatus: 503,
          error: "AI_GENERATION_FAILED",
          message:
            "AI interviewer service is currently experiencing high demand. Please click 'Retry Initialization' to reconnect.",
          details: err.message,
        };
    }
  }

  private formatSessionResponse(
    interview: InterviewSessionRecord,
    questions: InterviewQuestionRecord[],
    experienceLevel: string,
    generationMetadata?: Record<string, unknown>
  ): SessionResponsePayload {
    return {
      session: {
        id: interview.id,
        userId: interview.user_id,
        roleTitle: interview.role,
        experienceLevel,
        difficulty: interview.difficulty,
        currentState: "READY",
        startedAt: interview.started_at,
        currentQuestionIndex: 0,
        ...(generationMetadata ? { generationMetadata } : {}),
        questions: questions.map((q) => ({
          id: q.id,
          text: q.question,
          category: q.category,
          difficulty: q.difficulty,
          timeLimitSeconds: q.time_limit_seconds,
        })),
      },
    };
  }

  /**
   * 1. Question Generation & Session Initialization
   * Enforces ownership, DB-backed idempotency across isolates, and safe rollback on DB errors.
   */
  public async initializeInterviewQuestions(
    userId: string,
    rawBody: Record<string, unknown>
  ): Promise<OrchestratorResult<SessionResponsePayload>> {
    const validatedInput: ValidatedInterviewInput = validateAndSanitizeGenerationInput(rawBody);
    const {
      role,
      field,
      targetExperienceLevel,
      dbExperienceLevel,
      difficulty,
      mode,
      focusArea,
      skills,
      jobDescription,
      resumeContext,
      questionCount,
    } = validatedInput;

    const rawInterviewId = typeof rawBody.interviewId === "string" ? rawBody.interviewId.trim() : null;
    let interviewId: string | null = null;
    let existingInterviewRow: InterviewSessionRecord | null = null;

    if (rawInterviewId) {
      if (!UUID_REGEX.test(rawInterviewId)) {
        return {
          ok: false,
          error: {
            httpStatus: 400,
            error: "BAD_REQUEST",
            message: "Invalid interview ID format. Must be a valid UUID.",
          },
        };
      }
      interviewId = rawInterviewId;

      const existing = await this.store.getInterviewById(interviewId);
      if (!existing) {
        return {
          ok: false,
          error: {
            httpStatus: 404,
            error: "NOT_FOUND",
            message: "Interview session not found",
          },
        };
      }

      if (existing.user_id !== userId) {
        return {
          ok: false,
          error: {
            httpStatus: 403,
            error: "FORBIDDEN",
            message: "Access denied. You do not own this interview session.",
          },
        };
      }

      if (existing.status !== "in_progress") {
        return {
          ok: false,
          error: {
            httpStatus: 400,
            error: "INVALID_STATE",
            message: "Cannot generate questions for an inactive or completed interview session.",
          },
        };
      }

      const existingQuestions = await this.store.getSessionQuestions(interviewId);
      if (existingQuestions.length > 0) {
        return {
          ok: true,
          data: this.formatSessionResponse(existing, existingQuestions, existing.experience_level),
        };
      }

      existingInterviewRow = existing;
    }

    const lockKey = interviewId ? `init:${userId}:${interviewId}` : `init-user:${userId}`;
    if (this.inFlightKeys.has(lockKey)) {
      return {
        ok: false,
        error: {
          httpStatus: 409,
          error: "CONCURRENT_REQUEST",
          message: "Question generation is already in progress for this session. Please wait.",
        },
      };
    }

    this.inFlightKeys.add(lockKey);
    try {
      const pastQuestionTexts: string[] = [...validatedInput.previousQuestions];
      try {
        if (interviewId) {
          const currentQs = await this.store.getSessionQuestions(interviewId);
          for (const cq of currentQs) {
            if (cq.question && !pastQuestionTexts.includes(cq.question)) {
              pastQuestionTexts.push(cq.question);
            }
          }
        }
        const historical = await this.store.getPastQuestionsForRole(userId, role, interviewId, 12);
        for (const hq of historical) {
          if (hq && !pastQuestionTexts.includes(hq)) {
            pastQuestionTexts.push(hq);
          }
        }
      } catch (err) {
        console.warn("[Orchestrator] Non-fatal error loading past questions:", err);
      }

      const prompt = buildInterviewGenerationPrompt({
        ...validatedInput,
        previousQuestions: pastQuestionTexts,
      });

      const aiRes = await this.aiProvider.generateStructured({
        prompt,
        systemInstruction:
          "You are Ira, an expert, personable technical interviewer at ASCEND. Output strictly valid JSON matching the requested schema.",
        responseSchema: GEMINI_SCHEMAS.questionGeneration as Record<string, unknown>,
        validator: (raw) => validateGeneratedQuestions(raw, difficulty),
        temperature: 0.7,
      });

      if (!aiRes.success || !aiRes.data) {
        return { ok: false, error: this.mapAIErrorToHttp(aiRes.error) };
      }

      const aligned = aiRes.data.questions.map((item, idx): GeneratedQuestionItem => {
        let category = item.category;
        if (focusArea === "technical" && category === "behavioral") {
          category = idx === 2 ? "system_design" : "technical";
        } else if (focusArea === "behavioral" && category !== "behavioral") {
          category = "behavioral";
        } else if (focusArea === "system_design" && category !== "system_design") {
          category = "system_design";
        }
        return { ...item, category };
      });

      const uniqueValidated: GeneratedQuestionItem[] = [];
      for (const cand of aligned) {
        const isDup = uniqueValidated.some((existing) =>
          isNearDuplicateQuestion(existing.question, cand.question)
        );
        if (!isDup) {
          uniqueValidated.push(cand);
        }
      }

      const generatedQuestions = uniqueValidated.slice(0, questionCount);
      if (generatedQuestions.length === 0) {
        return {
          ok: false,
          error: {
            httpStatus: 502,
            error: "AI_INVALID_RESPONSE",
            message: "AI interviewer produced duplicate or invalid question entries. Please retry.",
          },
        };
      }

      let activeInterviewId = interviewId;
      let targetInterviewRow = existingInterviewRow;
      let newlyCreatedInterviewId: string | null = null;
      const nowIso = new Date(this.now()).toISOString();

      const generationMetadata = {
        role,
        role_description: validatedInput.roleDescription || undefined,
        field: field || undefined,
        mode,
        focus_area: focusArea,
        target_experience_level: targetExperienceLevel,
        db_experience_level: dbExperienceLevel,
        difficulty,
        skills,
        has_resume: Boolean(resumeContext),
        has_job_description: Boolean(jobDescription),
        previous_questions_count: pastQuestionTexts.length,
        model_used: aiRes.model,
        generated_at: nowIso,
      };

      if (!targetInterviewRow) {
        if (!activeInterviewId) {
          const threeMinutesAgo = new Date(this.now() - 3 * 60 * 1000).toISOString();
          const reusable = await this.store.getRecentEmptyInProgressInterview(userId, threeMinutesAgo);
          if (reusable) {
            targetInterviewRow = reusable;
            activeInterviewId = reusable.id;
          }
        }

        if (!targetInterviewRow) {
          const title = `${role} Interview - ${new Date(this.now()).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
          })}`;

          const created = await this.store.createInterviewSession({
            ...(activeInterviewId ? { id: activeInterviewId } : {}),
            user_id: userId,
            title,
            role,
            interview_type: mode,
            experience_level: dbExperienceLevel,
            difficulty,
            status: "in_progress",
            started_at: nowIso,
            general_performance: { generation_metadata: generationMetadata },
          });

          targetInterviewRow = created;
          activeInterviewId = created.id;
          newlyCreatedInterviewId = created.id;
        }
      } else if (activeInterviewId) {
        const existingPerf =
          typeof targetInterviewRow.general_performance === "object" &&
          targetInterviewRow.general_performance !== null
            ? targetInterviewRow.general_performance
            : {};
        await this.store.updateInterviewMetadata(activeInterviewId, {
          ...existingPerf,
          generation_metadata: generationMetadata,
        });
      }

      if (!activeInterviewId || !targetInterviewRow) {
        return {
          ok: false,
          error: {
            httpStatus: 500,
            error: "DATABASE_ERROR",
            message: "Interview session record could not be resolved",
          },
        };
      }

      const rowsToInsert: InsertInterviewQuestionRecord[] = generatedQuestions.map((q, idx) => ({
        interview_id: activeInterviewId!,
        question_number: idx + 1,
        question: q.question,
        category: q.category,
        difficulty: q.difficulty,
        time_limit_seconds: q.time_limit_seconds,
        metric_scores: {
          generation_context: {
            question_number: idx + 1,
            category: q.category,
            difficulty: q.difficulty,
            target_experience: targetExperienceLevel,
            focus_area: focusArea,
            role,
            skills: skills.slice(0, 5),
            generated_at: nowIso,
          },
        },
      }));

      let insertedQuestions: InterviewQuestionRecord[];
      try {
        const insertResult = await this.store.insertInterviewQuestions(rowsToInsert);
        if (insertResult.duplicateConflict) {
          // Another isolate won the DB unique constraint race; return the winner's questions idempotently
          const persistedQuestions = await this.store.getSessionQuestions(activeInterviewId);
          if (persistedQuestions.length > 0) {
            if (newlyCreatedInterviewId) {
              await this.store.deleteInterviewSession(newlyCreatedInterviewId).catch(() => {});
            }
            return {
              ok: true,
              data: this.formatSessionResponse(
                targetInterviewRow,
                persistedQuestions,
                targetExperienceLevel
              ),
            };
          }
          return {
            ok: false,
            error: {
              httpStatus: 409,
              error: "CONCURRENT_REQUEST",
              message: "Question generation conflicted with a concurrent request. Please retry.",
            },
          };
        }
        insertedQuestions = insertResult.inserted;
      } catch (insertErr) {
        if (newlyCreatedInterviewId) {
          await this.store.deleteInterviewSession(newlyCreatedInterviewId).catch(() => {});
        }
        return {
          ok: false,
          error: {
            httpStatus: 500,
            error: "DATABASE_ERROR",
            message: `Failed to save generated interview questions: ${
              insertErr instanceof Error ? insertErr.message : String(insertErr)
            }`,
          },
        };
      }

      return {
        ok: true,
        data: this.formatSessionResponse(targetInterviewRow, insertedQuestions, targetExperienceLevel, {
          role,
          roleDescription: validatedInput.roleDescription || undefined,
          field: field || undefined,
          mode,
          focusArea,
          targetExperienceLevel,
          difficulty,
          skills,
          hasResume: Boolean(resumeContext),
          hasJobDescription: Boolean(jobDescription),
        }),
      };
    } finally {
      this.inFlightKeys.delete(lockKey);
    }
  }

  /**
   * 2. Live Answer Evaluation & Adaptive Turn Generation
   * Rejects empty answers, prevents overwriting existing different answers, persists
   * candidate_response BEFORE calling Gemini, validates next_question before marking
   * the turn evaluated, and enforces deterministic follow-up/question/duration limits.
   */
  public async evaluateLiveAnswer(
    userId: string,
    input: {
      interviewId: string;
      questionId: string;
      candidateResponse: string;
      durationSeconds?: number;
      limits?: TurnLimitsInput;
    }
  ): Promise<OrchestratorResult<SubmitInterviewTurnResponse>> {
    if (!UUID_REGEX.test(input.interviewId) || !UUID_REGEX.test(input.questionId)) {
      return {
        ok: false,
        error: { httpStatus: 400, error: "BAD_REQUEST", message: "Invalid interview or question ID format." },
      };
    }

    const trimmedAnswer = typeof input.candidateResponse === "string" ? input.candidateResponse.trim() : "";
    if (!trimmedAnswer) {
      return {
        ok: false,
        error: { httpStatus: 400, error: "BAD_REQUEST", message: "Candidate answer cannot be empty." },
      };
    }

    const interview = await this.store.getInterviewById(input.interviewId);
    if (!interview) {
      return {
        ok: false,
        error: { httpStatus: 404, error: "NOT_FOUND", message: "Interview session not found" },
      };
    }
    if (interview.user_id !== userId) {
      return {
        ok: false,
        error: { httpStatus: 403, error: "FORBIDDEN", message: "Access denied. You do not own this interview session." },
      };
    }
    if (interview.status !== "in_progress") {
      return {
        ok: false,
        error: { httpStatus: 400, error: "INVALID_STATE", message: "Cannot evaluate answers for an inactive interview." },
      };
    }

    const questions = await this.store.getSessionQuestions(input.interviewId);
    const targetQuestion = questions.find((q) => q.id === input.questionId);
    if (!targetQuestion) {
      return {
        ok: false,
        error: { httpStatus: 404, error: "NOT_FOUND", message: "Question not found in this interview session." },
      };
    }

    const resolvedLimits = await this.resolveTurnLimits(userId, interview, questions, targetQuestion, input.limits);
    const nowMs = resolvedLimits.nowMs ?? this.now();
    const startedMs = Date.parse(resolvedLimits.startedAtIso);
    const elapsedMinutes = Number.isNaN(startedMs)
      ? 0
      : Math.max(0, Math.round(((nowMs - startedMs) / 60_000) * 10) / 10);
    const maxFollowUpsPerQuestion = resolvedLimits.allowFollowUps
      ? resolvedLimits.maxFollowUpsPerQuestion ?? 2
      : 0;
    const progress: TurnProgressInfo = {
      currentMainQuestionNumber: resolvedLimits.currentMainQuestionNumber,
      maxQuestions: resolvedLimits.maxQuestions,
      currentFollowUpCount: resolvedLimits.currentFollowUpCount,
      maxFollowUpsPerQuestion,
      elapsedMinutes,
      durationMinutes: resolvedLimits.durationMinutes,
    };

    // DB-backed idempotency: if this exact answer is already evaluated, return cached evaluation & persisted next question
    const existingEval = targetQuestion.metric_scores?.turn_evaluation as
      | TurnEvaluationPayload["evaluation"]
      | undefined;
    if (
      existingEval &&
      typeof targetQuestion.candidate_response === "string" &&
      targetQuestion.candidate_response.trim() === trimmedAnswer
    ) {
      const persistedNext = this.findPersistedNextQuestion(questions, targetQuestion);
      const storedDecision = targetQuestion.metric_scores?.turn_decision as TurnDecisionResult | undefined;
      const cachedDecision =
        storedDecision ?? this.computeNextTurnDecision(resolvedLimits, "NEXT_QUESTION");

      return {
        ok: true,
        data: {
          evaluation: existingEval,
          decision: cachedDecision,
          nextQuestion: persistedNext ? this.formatAdaptiveNextQuestion(persistedNext) : null,
          interviewShouldComplete: persistedNext ? false : cachedDecision.interviewShouldComplete,
          cached: true,
          progress,
        },
      };
    }

    const lockKey = `eval:${userId}:${input.questionId}`;
    if (this.inFlightKeys.has(lockKey)) {
      return {
        ok: false,
        error: {
          httpStatus: 409,
          error: "CONCURRENT_REQUEST",
          message: "Answer evaluation is already in progress for this question.",
        },
      };
    }

    this.inFlightKeys.add(lockKey);
    try {
      // Safeguard A: Atomic DB persistence BEFORE any AI invocation
      const persistRes = await this.store.saveCandidateAnswerFirst(targetQuestion.id, trimmedAnswer);
      if (persistRes.status === "conflict") {
        return {
          ok: false,
          error: {
            httpStatus: 409,
            error: "ANSWER_CONFLICT",
            message: "A different answer has already been submitted for this question.",
          },
        };
      }

      const prompt = this.buildLiveTurnPrompt(
        interview,
        questions,
        targetQuestion,
        trimmedAnswer,
        resolvedLimits,
        elapsedMinutes
      );

      const aiRes = await this.aiProvider.generateStructured({
        prompt,
        systemInstruction:
          "You are Ira, an expert technical interviewer and evaluator at ASCEND. Score strictly and accurately without inflation, adaptively choose whether to ask a contextual follow-up or advance, never repeat prior questions, and output strictly valid JSON.",
        responseSchema: GEMINI_SCHEMAS.turnEvaluation as Record<string, unknown>,
        validator: validateTurnEvaluation,
        temperature: 0.4,
      });

      if (!aiRes.success || !aiRes.data) {
        return { ok: false, error: this.mapAIErrorToHttp(aiRes.error) };
      }

      const decision = this.computeNextTurnDecision(
        resolvedLimits,
        aiRes.data.decision.recommended_next_action
      );

      let validatedNextItem: GeneratedQuestionItem | null = null;
      if (!decision.interviewShouldComplete && decision.action !== "END_INTERVIEW") {
        const candidateNext = aiRes.data.next_question ?? null;
        if (!candidateNext) {
          return {
            ok: false,
            error: {
              httpStatus: 502,
              error: "AI_INVALID_RESPONSE",
              message: "AI interviewer did not provide the next interview question. Please retry.",
            },
          };
        }

        const isDuplicate = questions.some((q) =>
          isNearDuplicateQuestion(q.question, candidateNext.question)
        );
        if (isDuplicate) {
          return {
            ok: false,
            error: {
              httpStatus: 502,
              error: "AI_INVALID_RESPONSE",
              message: "AI interviewer generated a duplicate question. Please retry.",
            },
          };
        }

        validatedNextItem = candidateNext;
      }

      const existingScores =
        typeof targetQuestion.metric_scores === "object" && targetQuestion.metric_scores !== null
          ? targetQuestion.metric_scores
          : {};
      await this.store.saveTurnEvaluation(targetQuestion.id, aiRes.data.evaluation, {
        ...existingScores,
        turn_evaluation: aiRes.data.evaluation,
        turn_decision: decision,
        duration_seconds:
          typeof input.durationSeconds === "number" && input.durationSeconds >= 0
            ? Math.floor(input.durationSeconds)
            : undefined,
        evaluated_at: new Date(this.now()).toISOString(),
      });

      let nextQuestion: AdaptiveNextQuestion | null = null;
      if (validatedNextItem) {
        const maxQuestionNum = questions.reduce((m, q) => Math.max(m, q.question_number), 0);
        const nextQuestionNumber = maxQuestionNum + 1;
        const isFollowUp = decision.action === "FOLLOW_UP";
        const nextMainQuestionNumber = isFollowUp
          ? resolvedLimits.currentMainQuestionNumber
          : resolvedLimits.currentMainQuestionNumber + 1;
        const nextFollowUpIndex = isFollowUp ? resolvedLimits.currentFollowUpCount + 1 : 0;

        let persistedRow = await this.store.insertNextQuestionIfAbsent({
          interview_id: input.interviewId,
          question_number: nextQuestionNumber,
          question: validatedNextItem.question,
          category: validatedNextItem.category,
          difficulty: validatedNextItem.difficulty,
          time_limit_seconds: validatedNextItem.time_limit_seconds,
          metric_scores: {
            generation_context: {
              question_number: nextQuestionNumber,
              action: decision.action,
              is_follow_up: isFollowUp,
              follow_up_index: nextFollowUpIndex,
              main_question_number: nextMainQuestionNumber,
              parent_question_id: targetQuestion.id,
              generated_at: new Date(this.now()).toISOString(),
            },
          },
        });

        if (!persistedRow) {
          const refreshed = await this.store.getSessionQuestions(input.interviewId);
          persistedRow =
            refreshed.find((q) => q.question_number === nextQuestionNumber) ?? null;
        }

        if (persistedRow) {
          nextQuestion = this.formatAdaptiveNextQuestion(persistedRow);
        }
      }

      return {
        ok: true,
        data: {
          evaluation: aiRes.data.evaluation,
          decision,
          nextQuestion,
          interviewShouldComplete: decision.interviewShouldComplete,
          cached: false,
          progress,
        },
      };
    } finally {
      this.inFlightKeys.delete(lockKey);
    }
  }

  private async resolveTurnLimits(
    userId: string,
    interview: InterviewSessionRecord,
    questions: InterviewQuestionRecord[],
    targetQuestion: InterviewQuestionRecord,
    explicitLimits?: TurnLimitsInput
  ): Promise<TurnLimitsInput> {
    if (explicitLimits) {
      return explicitLimits;
    }

    const profileLimits = this.store.getProfileLimits
      ? await this.store.getProfileLimits(userId)
      : { durationMinutes: 30, maxQuestions: 3, allowFollowUps: true };

    let mainQuestionNumber = 0;
    let followUpCount = 0;

    for (const q of questions) {
      const genCtx = (q.metric_scores as Record<string, unknown> | null | undefined)?.generation_context as
        | Record<string, unknown>
        | undefined;
      const isFollowUp =
        Boolean(genCtx?.is_follow_up) || genCtx?.action === "FOLLOW_UP";

      if (isFollowUp) {
        followUpCount += 1;
      } else {
        mainQuestionNumber += 1;
        followUpCount = 0;
      }

      if (q.id === targetQuestion.id) {
        break;
      }
    }

    return {
      startedAtIso: interview.started_at,
      durationMinutes: profileLimits.durationMinutes,
      maxQuestions: profileLimits.maxQuestions,
      currentMainQuestionNumber: Math.max(1, mainQuestionNumber),
      allowFollowUps: profileLimits.allowFollowUps,
      currentFollowUpCount: followUpCount,
      maxFollowUpsPerQuestion: 2,
      nowMs: this.now(),
    };
  }

  private findPersistedNextQuestion(
    questions: InterviewQuestionRecord[],
    targetQuestion: InterviewQuestionRecord
  ): InterviewQuestionRecord | null {
    const byParent = questions.find((q) => {
      const genCtx = (q.metric_scores as Record<string, unknown> | null | undefined)?.generation_context as
        | Record<string, unknown>
        | undefined;
      return genCtx?.parent_question_id === targetQuestion.id;
    });
    if (byParent) return byParent;

    return questions.find((q) => q.question_number === targetQuestion.question_number + 1) ?? null;
  }

  private formatAdaptiveNextQuestion(row: InterviewQuestionRecord): AdaptiveNextQuestion {
    const genCtx = (row.metric_scores as Record<string, unknown> | null | undefined)?.generation_context as
      | Record<string, unknown>
      | undefined;
    const isFollowUp = Boolean(genCtx?.is_follow_up) || genCtx?.action === "FOLLOW_UP";

    return {
      id: row.id,
      text: row.question,
      category: row.category,
      difficulty: row.difficulty,
      timeLimitSeconds: row.time_limit_seconds,
      isFollowUp,
      questionNumber: row.question_number,
    };
  }

  private buildLiveTurnPrompt(
    interview: InterviewSessionRecord,
    questions: InterviewQuestionRecord[],
    targetQuestion: InterviewQuestionRecord,
    trimmedAnswer: string,
    limits: TurnLimitsInput,
    elapsedMinutes: number
  ): string {
    const perf =
      typeof interview.general_performance === "object" && interview.general_performance !== null
        ? (interview.general_performance as Record<string, unknown>)
        : {};
    const genMeta =
      typeof perf.generation_metadata === "object" && perf.generation_metadata !== null
        ? (perf.generation_metadata as Record<string, unknown>)
        : {};

    const mode = typeof genMeta.mode === "string" ? genMeta.mode : interview.interview_type;
    const focusArea = typeof genMeta.focus_area === "string" ? genMeta.focus_area : "balanced";
    const experienceLevel =
      typeof genMeta.target_experience_level === "string"
        ? genMeta.target_experience_level
        : interview.experience_level;
    const roleDescription =
      typeof genMeta.role_description === "string" ? genMeta.role_description : "";
    const skills = Array.isArray(genMeta.skills)
      ? genMeta.skills.filter((s): s is string => typeof s === "string").slice(0, 10)
      : [];

    const maxFollowUps = limits.allowFollowUps ? limits.maxFollowUpsPerQuestion ?? 2 : 0;
    const canFollowUp = limits.allowFollowUps && limits.currentFollowUpCount < maxFollowUps;
    const remainingMainQuestions = Math.max(0, limits.maxQuestions - limits.currentMainQuestionNumber);
    const remainingMinutes = Math.max(0, Math.round(limits.durationMinutes - elapsedMinutes));

    const priorTurns = questions
      .filter((q) => q.question_number < targetQuestion.question_number && q.candidate_response)
      .slice(-6)
      .map((q) => {
        const evalSummary = (q.metric_scores as Record<string, unknown> | null | undefined)
          ?.turn_evaluation as Record<string, unknown> | undefined;
        const scoreStr = typeof evalSummary?.score === "number" ? ` [score: ${evalSummary.score}]` : "";
        return `Q${q.question_number} (${q.category}): ${q.question}\nA${q.question_number}${scoreStr}: ${String(q.candidate_response).slice(0, 400)}`;
      })
      .join("\n\n");

    return `Evaluate the candidate's response and decide the next adaptive interview turn.

INTERVIEW CONTEXT:
- Role: ${interview.role}${roleDescription ? ` (${roleDescription})` : ""}
- Mode: ${mode}
- Focus Area: ${focusArea}
- Difficulty: ${interview.difficulty}
- Experience Level: ${experienceLevel}${skills.length > 0 ? `\n- Target Skills: ${skills.join(", ")}` : ""}

PACING & CONSTRAINTS:
- Main Question Progress: ${limits.currentMainQuestionNumber} of ${limits.maxQuestions} (${remainingMainQuestions} main questions remaining)
- Follow-up Count on Current Topic: ${limits.currentFollowUpCount} of ${maxFollowUps} (Follow-up allowed: ${canFollowUp ? "YES" : "NO"})
- Time Elapsed: ${elapsedMinutes} min of ${limits.durationMinutes} min (${remainingMinutes} min remaining)
${priorTurns ? `\nPRIOR INTERVIEW TURNS:\n${priorTurns}\n` : ""}
CURRENT QUESTION (Q${targetQuestion.question_number}, ${targetQuestion.category}, ${targetQuestion.difficulty}):
"${targetQuestion.question}"

CANDIDATE RESPONSE:
"${trimmedAnswer}"

INSTRUCTIONS:
1. Evaluate accuracy, depth, clarity, and structure without score inflation.
2. Choose recommended_next_action:
   - "FOLLOW_UP" ONLY if Follow-up allowed is YES and probing deeper or clarifying gaps in the candidate's answer adds value.
   - "NEXT_QUESTION" or "CHANGE_TOPIC" if ready to move to a new main topic (and main questions remain).
   - "END_INTERVIEW" ONLY if all ${limits.maxQuestions} main questions are complete or remaining time is 0.
3. If the interview should continue, provide next_question tailored to the candidate's answer, role, and remaining topics. Never repeat any prior question.
4. Output strictly valid JSON matching the turn evaluation schema.`;
  }

  /**
   * 3. Deterministic Progression, Follow-up Limits, Duration & Termination Controller
   */
  public computeNextTurnDecision(
    limits: TurnLimitsInput,
    aiRecommendedAction: "FOLLOW_UP" | "NEXT_QUESTION" | "CHANGE_TOPIC" | "END_INTERVIEW"
  ): TurnDecisionResult {
    const nowMs = limits.nowMs ?? this.now();
    const startedMs = Date.parse(limits.startedAtIso);
    const maxDurationMs = Math.max(1, limits.durationMinutes) * 60_000;
    const maxFollowUps = limits.allowFollowUps ? limits.maxFollowUpsPerQuestion ?? 2 : 0;

    if (!Number.isNaN(startedMs) && nowMs - startedMs >= maxDurationMs) {
      return {
        action: "END_INTERVIEW",
        overridden: aiRecommendedAction !== "END_INTERVIEW",
        reason: "DURATION_EXPIRED",
        interviewShouldComplete: true,
      };
    }

    if (aiRecommendedAction === "FOLLOW_UP") {
      if (!limits.allowFollowUps || limits.currentFollowUpCount >= maxFollowUps) {
        if (limits.currentMainQuestionNumber >= limits.maxQuestions) {
          return {
            action: "END_INTERVIEW",
            overridden: true,
            reason: "MAX_QUESTIONS_AND_FOLLOWUPS_REACHED",
            interviewShouldComplete: true,
          };
        }
        return {
          action: "NEXT_QUESTION",
          overridden: true,
          reason: "FOLLOW_UP_LIMIT_REACHED",
          interviewShouldComplete: false,
        };
      }
      return {
        action: "FOLLOW_UP",
        overridden: false,
        reason: "FOLLOW_UP_ALLOWED",
        interviewShouldComplete: false,
      };
    }

    if (
      (aiRecommendedAction === "NEXT_QUESTION" || aiRecommendedAction === "CHANGE_TOPIC") &&
      limits.currentMainQuestionNumber >= limits.maxQuestions
    ) {
      return {
        action: "END_INTERVIEW",
        overridden: true,
        reason: "MAX_QUESTIONS_REACHED",
        interviewShouldComplete: true,
      };
    }

    if (aiRecommendedAction === "END_INTERVIEW") {
      if (limits.currentMainQuestionNumber < limits.maxQuestions) {
        return {
          action: "NEXT_QUESTION",
          overridden: true,
          reason: "BACKEND_CONTINUES_INTERVIEW",
          interviewShouldComplete: false,
        };
      }
      return {
        action: "END_INTERVIEW",
        overridden: false,
        reason: "AI_ENDED_INTERVIEW",
        interviewShouldComplete: true,
      };
    }

    return {
      action: aiRecommendedAction,
      overridden: false,
      reason: "PROGRESSION_ALLOWED",
      interviewShouldComplete: false,
    };
  }

  private extractPersistedFinalEvaluation(
    interview: InterviewSessionRecord
  ): FinalEvaluationPayload | null {
    if (
      interview.status !== "completed" ||
      typeof interview.overall_score !== "number" ||
      typeof interview.ai_summary !== "string" ||
      !interview.ai_summary.trim()
    ) {
      return null;
    }

    const parsed = validateFinalEvaluation({
      overall_score: interview.overall_score,
      ai_summary: interview.ai_summary,
      general_performance: interview.general_performance || {},
      role_specific_metrics: interview.role_specific_metrics || [],
      strong_domains: (interview.general_performance?.strong_domains as unknown[]) || [],
      focus_areas: (interview.general_performance?.focus_areas as unknown[]) || [],
      preparation_focus: (interview.general_performance?.preparation_focus as unknown[]) || [],
    });

    return parsed.success && parsed.data ? parsed.data : null;
  }

  /**
   * 4. Final Interview Evaluation
   * Atomic conditional transition prevents concurrent overwrites and preserves generation_metadata.
   */
  public async evaluateFinalSession(
    userId: string,
    interviewId: string
  ): Promise<OrchestratorResult<{ evaluation: FinalEvaluationPayload; cached: boolean }>> {
    if (!UUID_REGEX.test(interviewId)) {
      return {
        ok: false,
        error: { httpStatus: 400, error: "BAD_REQUEST", message: "Invalid interview ID format." },
      };
    }

    const interview = await this.store.getInterviewById(interviewId);
    if (!interview) {
      return {
        ok: false,
        error: { httpStatus: 404, error: "NOT_FOUND", message: "Interview session not found" },
      };
    }
    if (interview.user_id !== userId) {
      return {
        ok: false,
        error: { httpStatus: 403, error: "FORBIDDEN", message: "Access denied. You do not own this interview session." },
      };
    }
    if (interview.status === "cancelled") {
      return {
        ok: false,
        error: { httpStatus: 400, error: "INVALID_STATE", message: "Cannot evaluate a cancelled interview session." },
      };
    }

    const alreadyCompleted = this.extractPersistedFinalEvaluation(interview);
    if (alreadyCompleted) {
      return { ok: true, data: { evaluation: alreadyCompleted, cached: true } };
    }

    const lockKey = `final:${userId}:${interviewId}`;
    if (this.inFlightKeys.has(lockKey)) {
      return {
        ok: false,
        error: {
          httpStatus: 409,
          error: "CONCURRENT_REQUEST",
          message: "Final evaluation is already in progress for this interview.",
        },
      };
    }

    this.inFlightKeys.add(lockKey);
    try {
      const questions = await this.store.getSessionQuestions(interviewId);
      if (questions.length === 0) {
        return {
          ok: false,
          error: { httpStatus: 400, error: "INVALID_STATE", message: "No questions found for this interview." },
        };
      }

      const transcriptText = questions
        .map(
          (q, i) =>
            `Q${i + 1} (${q.category}, ${q.difficulty}): "${q.question}"\nCandidate Answer: "${
              q.candidate_response?.trim() || "(No response recorded)"
            }"`
        )
        .join("\n\n");

      const prompt = `Produce the final interview evaluation for a ${interview.difficulty} ${interview.role} candidate based on this transcript:\n\n${transcriptText}\n\nOutput strictly valid JSON matching the final evaluation schema.`;

      const aiRes = await this.aiProvider.generateStructured({
        prompt,
        systemInstruction:
          "You are Ira, a principal technical interviewer producing an authoritative final interview evaluation. Never fabricate scores; output strictly valid JSON.",
        responseSchema: GEMINI_SCHEMAS.finalEvaluation as Record<string, unknown>,
        validator: validateFinalEvaluation,
        temperature: 0.3,
      });

      if (!aiRes.success || !aiRes.data) {
        return { ok: false, error: this.mapAIErrorToHttp(aiRes.error) };
      }

      const saveRes = await this.store.saveFinalEvaluation(
        interviewId,
        aiRes.data,
        interview.general_performance
      );

      if (!saveRes.updated) {
        // Another isolate completed the interview concurrently; return the winner's persisted result
        const refreshed = await this.store.getInterviewById(interviewId);
        if (refreshed) {
          const persisted = this.extractPersistedFinalEvaluation(refreshed);
          if (persisted) {
            return { ok: true, data: { evaluation: persisted, cached: true } };
          }
        }
        return {
          ok: false,
          error: {
            httpStatus: 409,
            error: "CONCURRENT_REQUEST",
            message: "Interview was already finalized or modified concurrently.",
          },
        };
      }

      return { ok: true, data: { evaluation: aiRes.data, cached: false } };
    } finally {
      this.inFlightKeys.delete(lockKey);
    }
  }
}
