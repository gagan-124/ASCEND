import test from "node:test";
import assert from "node:assert/strict";
import { InterviewOrchestrator } from "../../../backend/supabase/functions/_shared/interviewOrchestrator.ts";

function createPostgresLikeStore(seed = {}) {
  const interviews = new Map(Object.entries(seed.interviews ?? {}));
  const questions = new Map(Object.entries(seed.questions ?? {}));
  const profileLimits = new Map(Object.entries(seed.profileLimits ?? {}));
  let seq = 100;

  return {
    interviews,
    questions,
    profileLimits,
    async getProfileLimits(userId) {
      return (
        profileLimits.get(userId) ?? {
          durationMinutes: 30,
          maxQuestions: 3,
          allowFollowUps: true,
        }
      );
    },
    async getInterviewById(interviewId) {
      return interviews.get(interviewId) ?? null;
    },
    async getSessionQuestions(interviewId) {
      return Array.from(questions.values())
        .filter((q) => q.interview_id === interviewId)
        .sort((a, b) => a.question_number - b.question_number);
    },
    async getRecentEmptyInProgressInterview() {
      return null;
    },
    async getPastQuestionsForRole() {
      return [];
    },
    async createInterviewSession(payload) {
      const id = payload.id ?? `00000000-0000-4000-8000-000000000${++seq}`;
      const row = { ...payload, id };
      interviews.set(id, row);
      return row;
    },
    async updateInterviewMetadata(interviewId, generalPerformance) {
      const existing = interviews.get(interviewId);
      if (existing) {
        interviews.set(interviewId, { ...existing, general_performance: generalPerformance });
      }
    },
    async insertInterviewQuestions(rows) {
      const inserted = [];
      for (const r of rows) {
        const dup = Array.from(questions.values()).some(
          (q) => q.interview_id === r.interview_id && q.question_number === r.question_number
        );
        if (dup) return { inserted: [], duplicateConflict: true };
      }
      for (const r of rows) {
        const id = `10000000-0000-4000-8000-000000000${++seq}`;
        const row = { ...r, id };
        questions.set(id, row);
        inserted.push(row);
      }
      return { inserted, duplicateConflict: false };
    },
    async insertNextQuestionIfAbsent(row) {
      if (seed.simulateInsertRace) {
        const existingWinner = {
          ...row,
          id: "20000000-0000-4000-8000-000000000999",
        };
        questions.set(existingWinner.id, existingWinner);
        return null;
      }
      const dup = Array.from(questions.values()).some(
        (q) => q.interview_id === row.interview_id && q.question_number === row.question_number
      );
      if (dup) return null;
      const id = `10000000-0000-4000-8000-000000000${++seq}`;
      const inserted = { ...row, id };
      questions.set(id, inserted);
      return inserted;
    },
    async deleteInterviewSession(interviewId) {
      interviews.delete(interviewId);
    },
    async saveCandidateAnswerFirst(questionId, candidateResponse) {
      const q = questions.get(questionId);
      if (!q) return { status: "conflict" };
      const existing = typeof q.candidate_response === "string" ? q.candidate_response.trim() : "";
      if (!existing) {
        questions.set(questionId, { ...q, candidate_response: candidateResponse });
        return { status: "persisted" };
      }
      if (existing === candidateResponse.trim()) {
        return { status: "already_persisted_same" };
      }
      return { status: "conflict" };
    },
    async saveTurnEvaluation(questionId, evaluation, metricScores) {
      const q = questions.get(questionId);
      if (!q) return;
      questions.set(questionId, {
        ...q,
        score: evaluation.score,
        status: evaluation.status,
        short_feedback: evaluation.short_feedback,
        metric_scores: metricScores,
      });
    },
    async saveFinalEvaluation() {
      return { updated: true };
    },
  };
}

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const otherUserId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const interviewId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const q1Id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function makeBaseInterview(overrides = {}) {
  return {
    id: interviewId,
    user_id: userId,
    role: "Backend Engineer",
    interview_type: "role",
    experience_level: "senior",
    difficulty: "hard",
    status: "in_progress",
    started_at: "2026-11-25T10:00:00.000Z",
    general_performance: {
      generation_metadata: {
        mode: "role",
        focus_area: "distributed_systems",
        target_experience_level: "senior",
        role_description: "Builds high-throughput APIs",
        skills: ["PostgreSQL", "Go", "Kafka"],
      },
    },
    ...overrides,
  };
}

function makeBaseQ1(overrides = {}) {
  return {
    id: q1Id,
    interview_id: interviewId,
    question_number: 1,
    question: "How do you design an idempotent payment webhook consumer in PostgreSQL?",
    category: "technical",
    difficulty: "hard",
    time_limit_seconds: 180,
    metric_scores: {
      generation_context: {
        question_number: 1,
        is_follow_up: false,
        follow_up_index: 0,
        main_question_number: 1,
      },
    },
    ...overrides,
  };
}

function makeEvalPayload(action = "NEXT_QUESTION", nextQuestionText = "Explain how you would partition a high-write Kafka topic for ordered event processing.") {
  return {
    evaluation: {
      score: 82,
      status: "Strong",
      short_feedback: "Good use of unique constraints and outbox pattern.",
      strengths: ["Mentioned unique idempotency key", "Addressed transaction boundaries"],
      gaps: ["Could detail deadlock retry handling"],
      metric_scores: {
        technical_accuracy: 85,
        depth: 80,
        clarity: 84,
        problem_solving: 79,
      },
    },
    decision: {
      recommended_next_action: action,
      reasoning: "Candidate demonstrated solid foundational knowledge.",
    },
    next_question:
      action === "END_INTERVIEW" && !nextQuestionText
        ? null
        : {
            question: nextQuestionText,
            category: "system_design",
            difficulty: "hard",
            time_limit_seconds: 210,
          },
  };
}

test("M3 Live Answer Evaluation & Adaptive Interview Turns (22 scenarios)", async (t) => {
  const baseNow = Date.parse("2026-11-25T10:05:00.000Z");

  await t.test("1. Valid answer persists answer before AI, evaluates, persists next question & returns SubmitInterviewTurnResponse", async () => {
    const callOrder = [];
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
    });
    const origSaveAnswer = store.saveCandidateAnswerFirst.bind(store);
    store.saveCandidateAnswerFirst = async (qid, ans) => {
      callOrder.push("saveCandidateAnswerFirst");
      return origSaveAnswer(qid, ans);
    };

    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          callOrder.push("generateStructured");
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 250,
            data: makeEvalPayload("NEXT_QUESTION"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "I store an idempotency key in a unique-indexed PostgreSQL table inside the same transaction.",
      durationSeconds: 95,
    });

    assert.equal(res.ok, true);
    assert.deepEqual(callOrder, ["saveCandidateAnswerFirst", "generateStructured"]);
    assert.equal(res.data.evaluation.score, 82);
    assert.equal(res.data.decision.action, "NEXT_QUESTION");
    assert.equal(res.data.interviewShouldComplete, false);
    assert.equal(res.data.cached, false);
    assert.ok(res.data.nextQuestion);
    assert.equal(res.data.nextQuestion.isFollowUp, false);
    assert.equal(res.data.nextQuestion.questionNumber, 2);
    assert.equal(res.data.progress.currentMainQuestionNumber, 1);
    assert.equal(res.data.progress.maxQuestions, 3);
    assert.equal(store.questions.get(q1Id).score, 82);
    assert.equal(store.questions.get(q1Id).metric_scores.duration_seconds, 95);
  });

  await t.test("2. Empty or whitespace-only answer rejected 400 before DB or AI", async () => {
    let aiCalls = 0;
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          aiCalls++;
          return { success: true, model: "gemini-3.5-flash-lite", latencyMs: 1, data: null };
        },
      },
      store,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "   \n  ",
    });

    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 400);
    assert.equal(aiCalls, 0);
  });

  await t.test("3. Conflicting answer returns 409 ANSWER_CONFLICT and preserves original", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1({ candidate_response: "Original answer." }) },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          throw new Error("Should not call AI on conflict");
        },
      },
      store,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Different replacement answer.",
    });

    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 409);
    assert.equal(res.error.error, "ANSWER_CONFLICT");
    assert.equal(store.questions.get(q1Id).candidate_response, "Original answer.");
  });

  await t.test("4. Retry same answer after 503 failure preserves answer and succeeds on retry", async () => {
    let fail = true;
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          if (fail) {
            return {
              success: false,
              model: "gemini-3.5-flash-lite",
              latencyMs: 50,
              error: { code: "AI_UNAVAILABLE", httpStatus: 503, message: "Busy", retryable: true },
            };
          }
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 120,
            data: makeEvalPayload("NEXT_QUESTION"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const r1 = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique constraint on webhook_event_id.",
    });
    assert.equal(r1.ok, false);
    assert.equal(r1.error.httpStatus, 503);
    assert.equal(store.questions.get(q1Id).candidate_response, "Unique constraint on webhook_event_id.");

    fail = false;
    const r2 = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique constraint on webhook_event_id.",
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.data.cached, false);
    assert.equal((await store.getSessionQuestions(interviewId)).length, 2);
  });

  await t.test("5. Idempotent retry of already-evaluated answer returns cached evaluation and persisted nextQuestion", async () => {
    let aiCalls = 0;
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          aiCalls++;
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("NEXT_QUESTION"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const first = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Use idempotency key with unique index.",
    });
    const second = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Use idempotency key with unique index.",
    });

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(second.data.cached, true);
    assert.equal(aiCalls, 1);
    assert.equal(second.data.nextQuestion?.id, first.data.nextQuestion?.id);
  });

  await t.test("6. Cross-user ownership check returns 403 FORBIDDEN", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview({ user_id: otherUserId }) },
      questions: { [q1Id]: makeBaseQ1() },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: { providerName: "gemini", modelId: "gemini-3.5-flash-lite", async generateStructured() { throw new Error("nope"); } },
      store,
    });
    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Some answer",
    });
    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 403);
  });

  await t.test("7. Inactive interview returns 400 INVALID_STATE", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview({ status: "completed" }) },
      questions: { [q1Id]: makeBaseQ1() },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: { providerName: "gemini", modelId: "gemini-3.5-flash-lite", async generateStructured() { throw new Error("nope"); } },
      store,
    });
    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Some answer",
    });
    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 400);
    assert.equal(res.error.error, "INVALID_STATE");
  });

  await t.test("8. Question not in interview returns 404 NOT_FOUND", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: {},
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: { providerName: "gemini", modelId: "gemini-3.5-flash-lite", async generateStructured() { throw new Error("nope"); } },
      store,
    });
    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Some answer",
    });
    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 404);
  });

  await t.test("9. Invalid UUID format returns 400 BAD_REQUEST", async () => {
    const store = createPostgresLikeStore();
    const orchestrator = new InterviewOrchestrator({
      aiProvider: { providerName: "gemini", modelId: "gemini-3.5-flash-lite", async generateStructured() { throw new Error("nope"); } },
      store,
    });
    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId: "not-a-uuid",
      questionId: q1Id,
      candidateResponse: "Some answer",
    });
    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 400);
  });

  await t.test("10. Adaptive FOLLOW_UP allowed persists follow-up metadata and returns isFollowUp=true", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("FOLLOW_UP", "What happens if the worker crashes after committing the DB row but before acking the webhook?"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "I insert the event ID into a table.",
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.decision.action, "FOLLOW_UP");
    assert.equal(res.data.nextQuestion.isFollowUp, true);
    const savedFollowUp = store.questions.get(res.data.nextQuestion.id);
    assert.equal(savedFollowUp.metric_scores.generation_context.is_follow_up, true);
    assert.equal(savedFollowUp.metric_scores.generation_context.follow_up_index, 1);
    assert.equal(savedFollowUp.metric_scores.generation_context.main_question_number, 1);
  });

  await t.test("11. Max 2 follow-ups per main question: 3rd FOLLOW_UP overridden to NEXT_QUESTION", async () => {
    const fu1Id = "11111111-1111-4111-8111-111111111111";
    const fu2Id = "22222222-2222-4222-8222-222222222222";
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: {
        [q1Id]: makeBaseQ1({ candidate_response: "A1" }),
        [fu1Id]: {
          id: fu1Id,
          interview_id: interviewId,
          question_number: 2,
          question: "Follow-up 1 on transaction scope?",
          category: "technical",
          difficulty: "hard",
          time_limit_seconds: 120,
          candidate_response: "A2",
          metric_scores: { generation_context: { is_follow_up: true, follow_up_index: 1, main_question_number: 1 } },
        },
        [fu2Id]: {
          id: fu2Id,
          interview_id: interviewId,
          question_number: 3,
          question: "Follow-up 2 on lock contention?",
          category: "technical",
          difficulty: "hard",
          time_limit_seconds: 120,
          metric_scores: { generation_context: { is_follow_up: true, follow_up_index: 2, main_question_number: 1 } },
        },
      },
    });

    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("FOLLOW_UP", "Explain how you monitor consumer lag in Kafka."),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: fu2Id,
      candidateResponse: "We use advisory locks and short transactions.",
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.decision.action, "NEXT_QUESTION");
    assert.equal(res.data.decision.overridden, true);
    assert.equal(res.data.decision.reason, "FOLLOW_UP_LIMIT_REACHED");
    assert.equal(res.data.nextQuestion.isFollowUp, false);
  });

  await t.test("12. allow_follow_ups=false overrides FOLLOW_UP to NEXT_QUESTION", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
      profileLimits: { [userId]: { durationMinutes: 30, maxQuestions: 3, allowFollowUps: false } },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("FOLLOW_UP", "Describe your approach to distributed tracing."),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique index prevents duplicates.",
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.decision.action, "NEXT_QUESTION");
    assert.equal(res.data.decision.overridden, true);
    assert.equal(res.data.nextQuestion.isFollowUp, false);
  });

  await t.test("13. Follow-up count resets on new main question (Q2 allows follow-ups after Q1 had 2)", async () => {
    const fu1Id = "11111111-1111-4111-8111-111111111111";
    const fu2Id = "22222222-2222-4222-8222-222222222222";
    const q2Id = "33333333-3333-4333-8333-333333333333";
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: {
        [q1Id]: makeBaseQ1({ candidate_response: "A1" }),
        [fu1Id]: {
          id: fu1Id, interview_id: interviewId, question_number: 2, question: "FU1", category: "technical", difficulty: "hard", time_limit_seconds: 120, candidate_response: "A2",
          metric_scores: { generation_context: { is_follow_up: true } },
        },
        [fu2Id]: {
          id: fu2Id, interview_id: interviewId, question_number: 3, question: "FU2", category: "technical", difficulty: "hard", time_limit_seconds: 120, candidate_response: "A3",
          metric_scores: { generation_context: { is_follow_up: true } },
        },
        [q2Id]: {
          id: q2Id, interview_id: interviewId, question_number: 4, question: "Design a distributed rate limiter.", category: "system_design", difficulty: "hard", time_limit_seconds: 240,
          metric_scores: { generation_context: { is_follow_up: false } },
        },
      },
    });

    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("FOLLOW_UP", "How do you avoid race conditions in Redis token bucket updates?"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q2Id,
      candidateResponse: "Use Redis with sliding window counters.",
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.decision.action, "FOLLOW_UP");
    assert.equal(res.data.progress.currentMainQuestionNumber, 2);
    assert.equal(res.data.progress.currentFollowUpCount, 0);
    assert.equal(res.data.nextQuestion.isFollowUp, true);
  });

  await t.test("14. Configured maxQuestions reached overrides NEXT_QUESTION to END_INTERVIEW", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
      profileLimits: { [userId]: { durationMinutes: 30, maxQuestions: 1, allowFollowUps: true } },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("NEXT_QUESTION"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique index + outbox.",
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.decision.action, "END_INTERVIEW");
    assert.equal(res.data.decision.reason, "MAX_QUESTIONS_REACHED");
    assert.equal(res.data.interviewShouldComplete, true);
    assert.equal(res.data.nextQuestion, null);
  });

  await t.test("15. maxQuestions reached AND follow-ups exhausted overrides FOLLOW_UP to END_INTERVIEW", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
      profileLimits: { [userId]: { durationMinutes: 30, maxQuestions: 1, allowFollowUps: false } },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("FOLLOW_UP"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique index.",
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.decision.action, "END_INTERVIEW");
    assert.equal(res.data.decision.reason, "MAX_QUESTIONS_AND_FOLLOWUPS_REACHED");
    assert.equal(res.data.interviewShouldComplete, true);
    assert.equal(res.data.nextQuestion, null);
  });

  await t.test("16. Duration expired overrides any action to END_INTERVIEW", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
      profileLimits: { [userId]: { durationMinutes: 15, maxQuestions: 5, allowFollowUps: true } },
    });
    const expiredNow = Date.parse("2026-11-25T10:15:00.000Z");
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("FOLLOW_UP"),
          };
        },
      },
      store,
      now: () => expiredNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique index.",
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.decision.action, "END_INTERVIEW");
    assert.equal(res.data.decision.reason, "DURATION_EXPIRED");
    assert.equal(res.data.interviewShouldComplete, true);
    assert.equal(res.data.nextQuestion, null);
  });

  await t.test("17. Premature AI END_INTERVIEW overridden to NEXT_QUESTION when main questions remain", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
      profileLimits: { [userId]: { durationMinutes: 30, maxQuestions: 3, allowFollowUps: true } },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("END_INTERVIEW", "How do you handle schema migrations with zero downtime?"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique index.",
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.decision.action, "NEXT_QUESTION");
    assert.equal(res.data.decision.overridden, true);
    assert.equal(res.data.decision.reason, "BACKEND_CONTINUES_INTERVIEW");
    assert.equal(res.data.interviewShouldComplete, false);
    assert.ok(res.data.nextQuestion);
  });

  await t.test("18. Missing next_question when interview continues returns 502 and does not mark turn evaluated", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: {
              ...makeEvalPayload("NEXT_QUESTION"),
              next_question: null,
            },
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique index.",
    });

    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 502);
    assert.equal(store.questions.get(q1Id).score, undefined);
    assert.equal(store.questions.get(q1Id).candidate_response, "Unique index.");
  });

  await t.test("19. Duplicate next_question returns 502 and does not mark turn evaluated", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload(
              "NEXT_QUESTION",
              "How do you design an idempotent payment webhook consumer in PostgreSQL?"
            ),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique index.",
    });

    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 502);
    assert.equal(store.questions.get(q1Id).score, undefined);
  });

  await t.test("20. Profile limits resolved via store.getProfileLimits when explicit limits omitted", async () => {
    let calledForUser = null;
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
      profileLimits: { [userId]: { durationMinutes: 45, maxQuestions: 7, allowFollowUps: true } },
    });
    const origGetLimits = store.getProfileLimits.bind(store);
    store.getProfileLimits = async (uid) => {
      calledForUser = uid;
      return origGetLimits(uid);
    };

    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("NEXT_QUESTION"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique index.",
    });

    assert.equal(res.ok, true);
    assert.equal(calledForUser, userId);
    assert.equal(res.data.progress.maxQuestions, 7);
    assert.equal(res.data.progress.durationMinutes, 45);
  });

  await t.test("21. Concurrent isolate race on insertNextQuestionIfAbsent falls back to persisted winner row", async () => {
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: { [q1Id]: makeBaseQ1() },
      simulateInsertRace: true,
    });

    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("NEXT_QUESTION"),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q1Id,
      candidateResponse: "Unique index.",
    });

    assert.equal(res.ok, true);
    assert.equal(res.data.nextQuestion.id, "20000000-0000-4000-8000-000000000999");
  });

  await t.test("22. Contextual prompt includes role, mode, focus_area, skills, prior Q/A history, and constraints", async () => {
    let capturedPrompt = "";
    const q2Id = "33333333-3333-4333-8333-333333333333";
    const store = createPostgresLikeStore({
      interviews: { [interviewId]: makeBaseInterview() },
      questions: {
        [q1Id]: makeBaseQ1({
          candidate_response: "I used an outbox table with Debezium.",
          metric_scores: { generation_context: { is_follow_up: false }, turn_evaluation: { score: 88 } },
        }),
        [q2Id]: {
          id: q2Id,
          interview_id: interviewId,
          question_number: 2,
          question: "How do you handle backpressure in Kafka consumers?",
          category: "system_design",
          difficulty: "hard",
          time_limit_seconds: 210,
          metric_scores: { generation_context: { is_follow_up: false } },
        },
      },
    });

    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured(req) {
          capturedPrompt = req.prompt;
          return {
            success: true,
            model: "gemini-3.5-flash-lite",
            latencyMs: 100,
            data: makeEvalPayload("NEXT_QUESTION", "Explain how you would design multi-region active-active failover."),
          };
        },
      },
      store,
      now: () => baseNow,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId: q2Id,
      candidateResponse: "Pause partitions and apply bounded queues.",
    });

    assert.equal(res.ok, true);
    assert.match(capturedPrompt, /Backend Engineer/);
    assert.match(capturedPrompt, /distributed_systems/);
    assert.match(capturedPrompt, /PostgreSQL, Go, Kafka/);
    assert.match(capturedPrompt, /I used an outbox table with Debezium/);
    assert.match(capturedPrompt, /Main Question Progress: 2 of 3/);
  });
});
