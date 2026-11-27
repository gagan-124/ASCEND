/**
 * Supabase PostgreSQL implementation of InterviewStore for Edge Functions.
 * Used exclusively after user JWT verification and ownership checks.
 */

import {
  type AnswerPersistenceResult,
  type CreateInterviewSessionRecord,
  type InsertInterviewQuestionRecord,
  type InterviewProfileLimits,
  type InterviewQuestionRecord,
  type InterviewSessionRecord,
  type InterviewStore,
} from "./interviewOrchestrator.ts";
import { type FinalEvaluationPayload, type TurnEvaluation } from "./validators.ts";

// Minimal structural type for SupabaseClient to keep _shared dependency-free
export interface SupabaseAdminLike {
  from: (table: string) => any;
}

function isUniqueConstraintError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "23505" || /duplicate key/i.test(err.message || "");
}

export class SupabaseInterviewStore implements InterviewStore {
  private readonly admin: SupabaseAdminLike;

  constructor(supabaseAdmin: SupabaseAdminLike) {
    this.admin = supabaseAdmin;
  }

  public async getProfileLimits(userId: string): Promise<InterviewProfileLimits> {
    const { data } = await this.admin
      .from("profiles")
      .select("interview_duration, questions_per_session, allow_follow_ups")
      .eq("id", userId)
      .maybeSingle();

    const durationRaw = typeof data?.interview_duration === "number" ? data.interview_duration : 30;
    const questionsRaw =
      typeof data?.questions_per_session === "number" ? data.questions_per_session : 3;
    const allowFollowUps =
      typeof data?.allow_follow_ups === "boolean" ? data.allow_follow_ups : true;

    return {
      durationMinutes: Math.max(5, Math.min(90, Math.floor(durationRaw))),
      maxQuestions: Math.max(1, Math.min(10, Math.floor(questionsRaw))),
      allowFollowUps,
    };
  }

  public async getInterviewById(interviewId: string): Promise<InterviewSessionRecord | null> {
    const { data, error } = await this.admin
      .from("interviews")
      .select("*")
      .eq("id", interviewId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to verify interview session: ${error.message}`);
    }
    return (data as InterviewSessionRecord | null) ?? null;
  }

  public async getSessionQuestions(interviewId: string): Promise<InterviewQuestionRecord[]> {
    const { data, error } = await this.admin
      .from("interview_questions")
      .select(
        "id, interview_id, question_number, question, category, difficulty, time_limit_seconds, candidate_response, score, status, short_feedback, metric_scores"
      )
      .eq("interview_id", interviewId)
      .order("question_number", { ascending: true });

    if (error) {
      throw new Error(`Failed to load interview questions: ${error.message}`);
    }
    return (data as InterviewQuestionRecord[] | null) ?? [];
  }

  public async getRecentEmptyInProgressInterview(
    userId: string,
    sinceIso: string
  ): Promise<InterviewSessionRecord | null> {
    const { data: recentEmptyInterviews } = await this.admin
      .from("interviews")
      .select(
        "id, user_id, role, interview_type, experience_level, difficulty, started_at, status, general_performance"
      )
      .eq("user_id", userId)
      .eq("status", "in_progress")
      .gte("started_at", sinceIso)
      .order("started_at", { ascending: false })
      .limit(3);

    if (!recentEmptyInterviews || recentEmptyInterviews.length === 0) {
      return null;
    }

    for (const candidate of recentEmptyInterviews as InterviewSessionRecord[]) {
      const { count } = await this.admin
        .from("interview_questions")
        .select("id", { count: "exact", head: true })
        .eq("interview_id", candidate.id);

      if (count === 0) {
        return candidate;
      }
    }
    return null;
  }

  public async getPastQuestionsForRole(
    userId: string,
    role: string,
    excludeInterviewId: string | null,
    limit: number
  ): Promise<string[]> {
    const { data: pastInterviews } = await this.admin
      .from("interviews")
      .select("id")
      .eq("user_id", userId)
      .eq("role", role)
      .order("created_at", { ascending: false })
      .limit(3);

    if (!pastInterviews || pastInterviews.length === 0) {
      return [];
    }

    const interviewIds = (pastInterviews as Array<{ id: string }>)
      .map((i) => i.id)
      .filter((id) => id !== excludeInterviewId);

    if (interviewIds.length === 0) {
      return [];
    }

    const { data: pastQuestions } = await this.admin
      .from("interview_questions")
      .select("question")
      .in("interview_id", interviewIds)
      .limit(limit);

    if (!pastQuestions) {
      return [];
    }

    return (pastQuestions as Array<{ question: string }>)
      .map((q) => q.question)
      .filter((q) => Boolean(q));
  }

  public async createInterviewSession(
    payload: CreateInterviewSessionRecord
  ): Promise<InterviewSessionRecord> {
    const { data, error } = await this.admin
      .from("interviews")
      .insert(payload)
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Failed to create interview session: ${error?.message || "Unknown error"}`);
    }
    return data as InterviewSessionRecord;
  }

  public async updateInterviewMetadata(
    interviewId: string,
    generalPerformance: Record<string, unknown>
  ): Promise<void> {
    await this.admin
      .from("interviews")
      .update({
        general_performance: generalPerformance,
        updated_at: new Date().toISOString(),
      })
      .eq("id", interviewId);
  }

  public async insertInterviewQuestions(
    rows: InsertInterviewQuestionRecord[]
  ): Promise<{ inserted: InterviewQuestionRecord[]; duplicateConflict: boolean }> {
    const { data, error } = await this.admin
      .from("interview_questions")
      .insert(rows)
      .select();

    if (error) {
      if (isUniqueConstraintError(error)) {
        return { inserted: [], duplicateConflict: true };
      }
      throw new Error(error.message || "Failed to insert interview questions");
    }
    if (!data) {
      throw new Error("Failed to insert interview questions");
    }
    return { inserted: data as InterviewQuestionRecord[], duplicateConflict: false };
  }

  public async insertNextQuestionIfAbsent(
    row: InsertInterviewQuestionRecord
  ): Promise<InterviewQuestionRecord | null> {
    const { data, error } = await this.admin
      .from("interview_questions")
      .insert(row)
      .select()
      .single();

    if (error) {
      if (isUniqueConstraintError(error)) {
        return null;
      }
      throw new Error(`Failed to persist follow-up question: ${error.message}`);
    }
    return (data as InterviewQuestionRecord | null) ?? null;
  }

  public async deleteInterviewSession(interviewId: string): Promise<void> {
    await this.admin.from("interviews").delete().eq("id", interviewId);
  }

  public async saveCandidateAnswerFirst(
    questionId: string,
    candidateResponse: string
  ): Promise<AnswerPersistenceResult> {
    const { data, error } = await this.admin
      .from("interview_questions")
      .update({
        candidate_response: candidateResponse,
        updated_at: new Date().toISOString(),
      })
      .eq("id", questionId)
      .or("candidate_response.is.null,candidate_response.eq.")
      .select("id")
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to preserve candidate answer: ${error.message}`);
    }

    if (data) {
      return { status: "persisted" };
    }

    // Row already had a non-empty candidate_response; inspect whether it's an idempotent retry or conflict
    const { data: existing, error: fetchErr } = await this.admin
      .from("interview_questions")
      .select("candidate_response")
      .eq("id", questionId)
      .maybeSingle();

    if (fetchErr || !existing) {
      throw new Error(`Failed to verify existing candidate answer: ${fetchErr?.message || "Not found"}`);
    }

    const existingText =
      typeof existing.candidate_response === "string" ? existing.candidate_response.trim() : "";
    if (existingText === candidateResponse.trim()) {
      return { status: "already_persisted_same" };
    }

    return { status: "conflict" };
  }

  public async saveTurnEvaluation(
    questionId: string,
    evaluation: TurnEvaluation,
    metricScores: Record<string, unknown>
  ): Promise<void> {
    const { error } = await this.admin
      .from("interview_questions")
      .update({
        score: evaluation.score,
        status: evaluation.status,
        short_feedback: evaluation.short_feedback,
        metric_scores: metricScores,
        updated_at: new Date().toISOString(),
      })
      .eq("id", questionId)
      .is("score", null);

    if (error) {
      throw new Error(`Failed to persist turn evaluation: ${error.message}`);
    }
  }

  public async saveFinalEvaluation(
    interviewId: string,
    finalEval: FinalEvaluationPayload,
    existingGeneralPerformance?: Record<string, unknown> | null
  ): Promise<{ updated: boolean }> {
    const preservedBase =
      typeof existingGeneralPerformance === "object" && existingGeneralPerformance !== null
        ? existingGeneralPerformance
        : {};

    const mergedGeneralPerformance: Record<string, unknown> = {
      ...preservedBase,
      ...finalEval.general_performance,
      strong_domains: finalEval.strong_domains,
      focus_areas: finalEval.focus_areas,
      preparation_focus: finalEval.preparation_focus,
    };

    const { data, error } = await this.admin
      .from("interviews")
      .update({
        status: "completed",
        completed_at: new Date().toISOString(),
        overall_score: finalEval.overall_score,
        ai_summary: finalEval.ai_summary,
        general_performance: mergedGeneralPerformance,
        role_specific_metrics: finalEval.role_specific_metrics,
        updated_at: new Date().toISOString(),
      })
      .eq("id", interviewId)
      .eq("status", "in_progress")
      .select("id")
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to persist final evaluation: ${error.message}`);
    }

    return { updated: Boolean(data) };
  }
}
