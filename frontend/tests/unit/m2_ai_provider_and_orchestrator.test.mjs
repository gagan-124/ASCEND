import test from "node:test";
import assert from "node:assert/strict";
import { GeminiProvider } from "../../../backend/supabase/functions/_shared/geminiProvider.ts";
import { InterviewOrchestrator } from "../../../backend/supabase/functions/_shared/interviewOrchestrator.ts";
import {
  GEMINI_SCHEMAS,
  validateGeneratedQuestions,
} from "../../../backend/supabase/functions/_shared/validators.ts";

/**
 * Simulates PostgreSQL constraints (UNIQUE (interview_id, question_number),
 * conditional UPDATEs on candidate_response and interviews.status) across isolates.
 */
function createPostgresLikeStore(seed = {}) {
  const interviews = new Map(Object.entries(seed.interviews || {}));
  const questions = new Map(Object.entries(seed.questions || {}));
  const deletedInterviews = [];
  let idSeq = 1;

  return {
    interviews,
    questions,
    deletedInterviews,
    failOnInsertQuestions: false,
    failOnSaveFinalEvaluation: false,
    async getInterviewById(id) {
      const row = interviews.get(id);
      return row ? structuredClone(row) : null;
    },
    async getSessionQuestions(interviewId) {
      return Array.from(questions.values())
        .filter((q) => q.interview_id === interviewId)
        .sort((a, b) => a.question_number - b.question_number)
        .map((q) => structuredClone(q));
    },
    async getRecentEmptyInProgressInterview() {
      return null;
    },
    async getPastQuestionsForRole() {
      return [];
    },
    async createInterviewSession(payload) {
      const id = payload.id || `11111111-1111-4111-8111-11111111111${idSeq++}`;
      const row = { ...structuredClone(payload), id };
      interviews.set(id, row);
      return structuredClone(row);
    },
    async updateInterviewMetadata(interviewId, generalPerformance) {
      const existing = interviews.get(interviewId);
      if (existing) {
        existing.general_performance = structuredClone(generalPerformance);
      }
    },
    async insertInterviewQuestions(rows) {
      if (this.failOnInsertQuestions) {
        throw new Error("Simulated DB insert failure");
      }
      // Enforce UNIQUE (interview_id, question_number)
      for (const r of rows) {
        const dup = Array.from(questions.values()).some(
          (q) => q.interview_id === r.interview_id && q.question_number === r.question_number
        );
        if (dup) {
          return { inserted: [], duplicateConflict: true };
        }
      }
      const inserted = rows.map((r) => {
        const id = `22222222-2222-4222-8222-22222222222${idSeq++}`;
        const row = { ...structuredClone(r), id };
        questions.set(id, row);
        return structuredClone(row);
      });
      return { inserted, duplicateConflict: false };
    },
    async insertNextQuestionIfAbsent(row) {
      const dup = Array.from(questions.values()).some(
        (q) => q.interview_id === row.interview_id && q.question_number === row.question_number
      );
      if (dup) return null;
      const id = `33333333-3333-4333-8333-33333333333${idSeq++}`;
      const created = { ...structuredClone(row), id };
      questions.set(id, created);
      return structuredClone(created);
    },
    async deleteInterviewSession(interviewId) {
      deletedInterviews.push(interviewId);
      interviews.delete(interviewId);
    },
    async saveCandidateAnswerFirst(questionId, candidateResponse) {
      const q = questions.get(questionId);
      if (!q) throw new Error("Question not found");
      const existing = typeof q.candidate_response === "string" ? q.candidate_response.trim() : "";
      if (!existing) {
        q.candidate_response = candidateResponse;
        return { status: "persisted" };
      }
      if (existing === candidateResponse.trim()) {
        return { status: "already_persisted_same" };
      }
      return { status: "conflict" };
    },
    async saveTurnEvaluation(questionId, evaluation, metricScores) {
      const q = questions.get(questionId);
      if (q && (q.score === undefined || q.score === null)) {
        q.score = evaluation.score;
        q.status = evaluation.status;
        q.short_feedback = evaluation.short_feedback;
        q.metric_scores = structuredClone(metricScores);
      }
    },
    async saveFinalEvaluation(interviewId, finalEval, existingGeneralPerformance) {
      if (this.failOnSaveFinalEvaluation) {
        throw new Error("Simulated DB write failure on final evaluation");
      }
      const i = interviews.get(interviewId);
      if (!i || i.status !== "in_progress") {
        return { updated: false };
      }
      const preserved =
        typeof existingGeneralPerformance === "object" && existingGeneralPerformance !== null
          ? existingGeneralPerformance
          : {};
      i.status = "completed";
      i.overall_score = finalEval.overall_score;
      i.ai_summary = finalEval.ai_summary;
      i.general_performance = {
        ...structuredClone(preserved),
        ...finalEval.general_performance,
        strong_domains: finalEval.strong_domains,
        focus_areas: finalEval.focus_areas,
        preparation_focus: finalEval.preparation_focus,
      };
      i.role_specific_metrics = finalEval.role_specific_metrics;
      return { updated: true };
    },
  };
}

test("M2 GeminiProvider & Free-Tier Quota Handling", async (t) => {
  const apiKey = "test-key";

  await t.test("1. Provider sends thinkingConfig when configured and validates structured response", async () => {
    let capturedBody = null;
    const provider = new GeminiProvider({
      apiKey,
      model: "gemini-3.6-flash",
      thinkingLevel: "MINIMAL",
      fetchFn: async (_url, init) => {
        capturedBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        questions: [
                          {
                            question: "How does PostgreSQL HOT update avoid B-Tree index write amplification?",
                            category: "technical",
                            difficulty: "hard",
                            time_limit_seconds: 180,
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        };
      },
    });

    const res = await provider.generateStructured({
      prompt: "Generate 1 question",
      systemInstruction: "You are Ira.",
      responseSchema: GEMINI_SCHEMAS.questionGeneration,
      validator: validateGeneratedQuestions,
    });

    assert.equal(res.success, true);
    assert.equal(res.provider, "gemini");
    assert.equal(res.model, "gemini-3.6-flash");
    assert.equal(res.httpStatus, 200);
    assert.deepEqual(capturedBody.generationConfig.thinkingConfig, { thinkingLevel: "MINIMAL" });
  });

  await t.test("2. Daily quota exhaustion (429 FreeTier RPD) fails fast without retrying", async () => {
    let calls = 0;
    const provider = new GeminiProvider({
      apiKey,
      maxRetries: 3,
      fetchFn: async () => {
        calls += 1;
        return {
          ok: false,
          status: 429,
          headers: new Headers(),
          text: async () =>
            JSON.stringify({
              error: {
                code: 429,
                status: "RESOURCE_EXHAUSTED",
                details: [
                  {
                    "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                    violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaValue: "20" }],
                  },
                  { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "53804s" },
                ],
              },
            }),
        };
      },
    });

    const res = await provider.generateStructured({ prompt: "Generate" });
    assert.equal(res.success, false);
    assert.equal(calls, 1, "Must never retry daily quota exhaustion");
    assert.equal(res.error?.code, "DAILY_QUOTA_EXHAUSTED");
    assert.equal(res.error?.retryable, false);
    assert.equal(res.error?.retryAfterSeconds, 53804);
  });

  await t.test("3. Transient 429 with short Retry-After header retries once and succeeds", async () => {
    let calls = 0;
    const provider = new GeminiProvider({
      apiKey,
      maxRetries: 1,
      fetchFn: async () => {
        calls += 1;
        if (calls === 1) {
          return {
            ok: false,
            status: 429,
            headers: new Headers({ "Retry-After": "0" }),
            text: async () => '{"error":{"code":429,"message":"Rate limit per minute exceeded"}}',
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        questions: [
                          {
                            question: "Explain connection pooling trade-offs in high-concurrency PostgreSQL.",
                            category: "technical",
                            difficulty: "medium",
                            time_limit_seconds: 180,
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        };
      },
    });

    const res = await provider.generateStructured({
      prompt: "Generate",
      validator: validateGeneratedQuestions,
    });
    assert.equal(res.success, true);
    assert.equal(calls, 2);
  });

  await t.test("4. Transient 429 with Retry-After > 5s fails fast without blocking interactive request", async () => {
    let calls = 0;
    const provider = new GeminiProvider({
      apiKey,
      maxRetries: 2,
      fetchFn: async () => {
        calls += 1;
        return {
          ok: false,
          status: 429,
          headers: new Headers({ "Retry-After": "30" }),
          text: async () => '{"error":{"code":429,"message":"RPM exceeded"}}',
        };
      },
    });

    const res = await provider.generateStructured({ prompt: "Generate" });
    assert.equal(res.success, false);
    assert.equal(calls, 1);
    assert.equal(res.error?.code, "RATE_LIMITED");
    assert.equal(res.error?.retryAfterSeconds, 30);
    assert.equal(res.error?.retryable, false);
  });

  await t.test("5. Invalid model responses & auth/503/504 errors normalize cleanly", async () => {
    const providerMalformed = new GeminiProvider({
      apiKey,
      maxRetries: 0,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ candidates: [{ content: { parts: [{ text: "not-json{" }] } }] }),
      }),
    });
    assert.equal((await providerMalformed.generateStructured({ prompt: "Test" })).error?.code, "MALFORMED_RESPONSE");

    let authCalls = 0;
    const authProvider = new GeminiProvider({
      apiKey,
      maxRetries: 2,
      fetchFn: async () => {
        authCalls += 1;
        return { ok: false, status: 401, headers: new Headers(), text: async () => "Invalid key" };
      },
    });
    const authRes = await authProvider.generateStructured({ prompt: "Test" });
    assert.equal(authCalls, 1);
    assert.equal(authRes.error?.code, "AUTH_ERROR");

    let s503Calls = 0;
    const s503Provider = new GeminiProvider({
      apiKey,
      maxRetries: 1,
      fetchFn: async () => {
        s503Calls += 1;
        return { ok: false, status: 503, headers: new Headers(), text: async () => "Overloaded" };
      },
    });
    const s503Res = await s503Provider.generateStructured({ prompt: "Test" });
    assert.equal(s503Calls, 2);
    assert.equal(s503Res.error?.code, "SERVICE_UNAVAILABLE");

    let timeoutCalls = 0;
    const timeoutProvider = new GeminiProvider({
      apiKey,
      maxRetries: 1,
      timeoutMs: 50,
      fetchFn: async () => {
        timeoutCalls += 1;
        const err = new Error("Signal timed out.");
        err.name = "TimeoutError";
        throw err;
      },
    });
    const timeoutRes = await timeoutProvider.generateStructured({ prompt: "Test" });
    assert.equal(timeoutCalls, 2);
    assert.equal(timeoutRes.error?.code, "TIMEOUT");
  });
});

test("M2.1 InterviewOrchestrator Hardening & Distributed Persistence Suite", async (t) => {
  const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const otherUserId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const interviewId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const questionId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  const validTurnResponse = {
    evaluation: {
      score: 68,
      status: "Meets Expectations",
      category_scores: {
        answer_correctness: 75,
        technical_depth: 60,
        problem_solving: 70,
        communication: 75,
        delivery_confidence: 70,
        clarity: 72,
      },
      strengths: ["Explained read lookup"],
      improvements: ["Discuss page splits"],
      short_feedback: "Solid start; expand on write amplification.",
      evaluator_feedback: "Good read overview; elaborate on B-Tree write costs.",
      knowledge_gaps: ["Page splits", "WAL overhead"],
    },
    decision: {
      recommended_next_action: "FOLLOW_UP",
      recommended_focus: "Write path",
    },
    next_question: {
      question: "How do B-Tree page splits and WAL logging degrade PostgreSQL write throughput during bulk inserts?",
      category: "technical",
      difficulty: "hard",
      time_limit_seconds: 180,
    },
  };

  const validFinalResponse = {
    overall_score: 78,
    ai_summary: "Strong caching knowledge with moderate database internals depth.",
    general_performance: {
      answerCorrectness: 80,
      communication: 82,
      clarity: 80,
      deliveryConfidence: 76,
      problemSolving: 78,
      technicalDepth: 74,
    },
    role_specific_metrics: [{ name: "Database Internals", score: 74 }],
    strong_domains: [{ domain: "Caching", explanation: "Solid", evidence: "Q1" }],
    focus_areas: [{ domain: "DB Internals", level: "Focus Area", explanation: "Missed WAL", evidence: "Q1" }],
    preparation_focus: [{ category: "Postgres", leadInText: "Study WAL", bulletPoints: ["Read docs"] }],
  };

  await t.test("1. Rejects empty or whitespace-only candidate answers without touching DB or AI", async () => {
    let aiCalls = 0;
    const store = createPostgresLikeStore({
      interviews: {
        [interviewId]: {
          id: interviewId,
          user_id: userId,
          role: "Backend Engineer",
          interview_type: "role",
          experience_level: "senior",
          difficulty: "hard",
          status: "in_progress",
          started_at: new Date().toISOString(),
        },
      },
      questions: {
        [questionId]: {
          id: questionId,
          interview_id: interviewId,
          question_number: 1,
          question: "Explain B-Tree write amplification.",
          category: "technical",
          difficulty: "hard",
          time_limit_seconds: 180,
        },
      },
    });

    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          aiCalls += 1;
          throw new Error("Should not call AI");
        },
      },
      store,
    });

    const res = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId,
      candidateResponse: "   \n\t  ",
      limits: {
        startedAtIso: new Date().toISOString(),
        durationMinutes: 30,
        maxQuestions: 3,
        currentMainQuestionNumber: 1,
        allowFollowUps: true,
        currentFollowUpCount: 0,
      },
    });

    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 400);
    assert.equal(aiCalls, 0);
    assert.equal(store.questions.get(questionId).candidate_response, undefined);
  });

  await t.test("2. Repeated answer submissions: retries after AI failure and caches after evaluation", async () => {
    const store = createPostgresLikeStore({
      interviews: {
        [interviewId]: {
          id: interviewId,
          user_id: userId,
          role: "Backend Engineer",
          interview_type: "role",
          experience_level: "senior",
          difficulty: "hard",
          status: "in_progress",
          started_at: new Date().toISOString(),
        },
      },
      questions: {
        [questionId]: {
          id: questionId,
          interview_id: interviewId,
          question_number: 1,
          question: "Explain B-Tree write amplification.",
          category: "technical",
          difficulty: "hard",
          time_limit_seconds: 180,
        },
      },
    });

    let aiMode = "503";
    let aiCalls = 0;
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          aiCalls += 1;
          if (aiMode === "503") {
            return {
              success: false,
              provider: "gemini",
              model: "gemini-3.5-flash-lite",
              httpStatus: 503,
              latencyMs: 100,
              attempts: 2,
              error: { code: "SERVICE_UNAVAILABLE", message: "High demand", httpStatus: 503, retryable: true },
            };
          }
          return {
            success: true,
            provider: "gemini",
            model: "gemini-3.5-flash-lite",
            httpStatus: 200,
            latencyMs: 1200,
            attempts: 1,
            data: validTurnResponse,
          };
        },
      },
      store,
    });

    const limits = {
      startedAtIso: new Date().toISOString(),
      durationMinutes: 30,
      maxQuestions: 3,
      currentMainQuestionNumber: 1,
      allowFollowUps: true,
      currentFollowUpCount: 0,
    };

    // First submit: AI fails 503, answer is preserved
    const r1 = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId,
      candidateResponse: "B-Tree writes update index pages.",
      limits,
    });
    assert.equal(r1.ok, false);
    assert.equal(r1.error.httpStatus, 503);
    assert.equal(store.questions.get(questionId).candidate_response, "B-Tree writes update index pages.");

    // Second submit (retry same answer): AI succeeds, persists score/status/short_feedback/follow-up
    aiMode = "ok";
    const r2 = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId,
      candidateResponse: "B-Tree writes update index pages.",
      limits,
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.data.cached, false);
    assert.equal(store.questions.get(questionId).score, 68);
    assert.equal(store.questions.get(questionId).status, "Meets Expectations");
    assert.equal(store.questions.get(questionId).short_feedback, "Solid start; expand on write amplification.");
    assert.equal((await store.getSessionQuestions(interviewId)).length, 2); // Follow-up persisted

    // Third submit (same answer): returns cached evaluation without calling AI
    const r3 = await orchestrator.evaluateLiveAnswer(userId, {
      interviewId,
      questionId,
      candidateResponse: "B-Tree writes update index pages.",
      limits,
    });
    assert.equal(r3.ok, true);
    assert.equal(r3.data.cached, true);
    assert.equal(aiCalls, 2);
  });

  await t.test("3. Conflicting answer submission returns 409 ANSWER_CONFLICT and never overwrites", async () => {
    const store = createPostgresLikeStore({
      interviews: {
        [interviewId]: {
          id: interviewId,
          user_id: userId,
          role: "Backend Engineer",
          interview_type: "role",
          experience_level: "senior",
          difficulty: "hard",
          status: "in_progress",
          started_at: new Date().toISOString(),
        },
      },
      questions: {
        [questionId]: {
          id: questionId,
          interview_id: interviewId,
          question_number: 1,
          question: "Explain B-Tree write amplification.",
          category: "technical",
          difficulty: "hard",
          time_limit_seconds: 180,
          candidate_response: "Original persisted answer.",
        },
      },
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
      questionId,
      candidateResponse: "Different overwriting answer.",
      limits: {
        startedAtIso: new Date().toISOString(),
        durationMinutes: 30,
        maxQuestions: 3,
        currentMainQuestionNumber: 1,
        allowFollowUps: true,
        currentFollowUpCount: 0,
      },
    });

    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 409);
    assert.equal(res.error.error, "ANSWER_CONFLICT");
    assert.equal(store.questions.get(questionId).candidate_response, "Original persisted answer.");
  });

  await t.test("4. Cross-isolate concurrency: two orchestrator instances do not insert duplicate questions", async () => {
    const store = createPostgresLikeStore({
      interviews: {
        [interviewId]: {
          id: interviewId,
          user_id: userId,
          role: "Backend Engineer",
          interview_type: "role",
          experience_level: "mid",
          difficulty: "medium",
          status: "in_progress",
          started_at: new Date().toISOString(),
        },
      },
    });

    let callSeq = 0;
    const makeAI = () => ({
      providerName: "gemini",
      modelId: "gemini-3.5-flash-lite",
      async generateStructured() {
        const seq = ++callSeq;
        // Simulate concurrent latency across isolates
        await new Promise((r) => setTimeout(r, seq === 1 ? 10 : 25));
        return {
          success: true,
          provider: "gemini",
          model: "gemini-3.5-flash-lite",
          httpStatus: 200,
          latencyMs: 20,
          attempts: 1,
          data: {
            questions: [
              {
                question: `Generated question from isolate ${seq} on distributed locking?`,
                category: "technical",
                difficulty: "medium",
                time_limit_seconds: 180,
              },
            ],
          },
        };
      },
    });

    // Two separate orchestrator instances (separate inFlightKeys Sets, simulating two Edge Function isolates)
    const isolate1 = new InterviewOrchestrator({ aiProvider: makeAI(), store });
    const isolate2 = new InterviewOrchestrator({ aiProvider: makeAI(), store });

    const [r1, r2] = await Promise.all([
      isolate1.initializeInterviewQuestions(userId, { interviewId, questionCount: 1 }),
      isolate2.initializeInterviewQuestions(userId, { interviewId, questionCount: 1 }),
    ]);

    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    const persisted = await store.getSessionQuestions(interviewId);
    assert.equal(persisted.length, 1, "Must never duplicate question_number=1 across isolates");
    assert.equal(r1.data.session.questions[0].id, r2.data.session.questions[0].id);
  });

  await t.test("5. DB insert failure cleans up newly created orphan interview session", async () => {
    const store = createPostgresLikeStore();
    store.failOnInsertQuestions = true;

    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            provider: "gemini",
            model: "gemini-3.5-flash-lite",
            httpStatus: 200,
            latencyMs: 50,
            attempts: 1,
            data: {
              questions: [
                {
                  question: "How do you design an idempotent payment webhook handler?",
                  category: "technical",
                  difficulty: "medium",
                  time_limit_seconds: 180,
                },
              ],
            },
          };
        },
      },
      store,
    });

    const res = await orchestrator.initializeInterviewQuestions(userId, { role: "Backend Engineer", questionCount: 1 });
    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 500);
    assert.equal(store.deletedInterviews.length, 1);
    assert.equal(store.interviews.size, 0);
  });

  await t.test("6 & 7. Gemini 429 daily quota and 504 timeout preserve candidate answer without fabricating evaluation", async () => {
    for (const errCase of [
      { code: "DAILY_QUOTA_EXHAUSTED", httpStatus: 429, retryable: false },
      { code: "TIMEOUT", httpStatus: 504, retryable: true },
    ]) {
      const store = createPostgresLikeStore({
        interviews: {
          [interviewId]: {
            id: interviewId,
            user_id: userId,
            role: "Backend Engineer",
            interview_type: "role",
            experience_level: "senior",
            difficulty: "hard",
            status: "in_progress",
            started_at: new Date().toISOString(),
          },
        },
        questions: {
          [questionId]: {
            id: questionId,
            interview_id: interviewId,
            question_number: 1,
            question: "Explain B-Tree write amplification.",
            category: "technical",
            difficulty: "hard",
            time_limit_seconds: 180,
          },
        },
      });

      const orchestrator = new InterviewOrchestrator({
        aiProvider: {
          providerName: "gemini",
          modelId: "gemini-3.5-flash-lite",
          async generateStructured() {
            return {
              success: false,
              provider: "gemini",
              model: "gemini-3.5-flash-lite",
              httpStatus: errCase.httpStatus,
              latencyMs: 100,
              attempts: 1,
              error: { ...errCase, message: `Simulated ${errCase.code}` },
            };
          },
        },
        store,
      });

      const res = await orchestrator.evaluateLiveAnswer(userId, {
        interviewId,
        questionId,
        candidateResponse: "Preserved answer text.",
        limits: {
          startedAtIso: new Date().toISOString(),
          durationMinutes: 30,
          maxQuestions: 3,
          currentMainQuestionNumber: 1,
          allowFollowUps: true,
          currentFollowUpCount: 0,
        },
      });

      assert.equal(res.ok, false);
      assert.equal(res.error.httpStatus, errCase.httpStatus);
      assert.equal(store.questions.get(questionId).candidate_response, "Preserved answer text.");
      assert.equal(store.questions.get(questionId).score, undefined);
    }
  });

  await t.test("8, 9, 10 & 11. Final evaluation: concurrency across isolates, DB write failure, caching & metadata preservation", async () => {
    const initialMetadata = { role: "Backend Engineer", focus_area: "technical", model_used: "gemini-3.5-flash-lite" };
    const store = createPostgresLikeStore({
      interviews: {
        [interviewId]: {
          id: interviewId,
          user_id: userId,
          role: "Backend Engineer",
          interview_type: "role",
          experience_level: "senior",
          difficulty: "hard",
          status: "in_progress",
          started_at: new Date().toISOString(),
          general_performance: { generation_metadata: initialMetadata },
        },
      },
      questions: {
        [questionId]: {
          id: questionId,
          interview_id: interviewId,
          question_number: 1,
          question: "Explain B-Tree write amplification.",
          category: "technical",
          difficulty: "hard",
          time_limit_seconds: 180,
          candidate_response: "Answer",
        },
      },
    });

    // A. DB write failure keeps status in_progress
    store.failOnSaveFinalEvaluation = true;
    const isolateA = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          return {
            success: true,
            provider: "gemini",
            model: "gemini-3.5-flash-lite",
            httpStatus: 200,
            latencyMs: 500,
            attempts: 1,
            data: validFinalResponse,
          };
        },
      },
      store,
    });
    await assert.rejects(() => isolateA.evaluateFinalSession(userId, interviewId));
    assert.equal(store.interviews.get(interviewId).status, "in_progress");

    // B. Concurrent final evaluation across two isolates: only one writes, other returns winner's persisted result
    store.failOnSaveFinalEvaluation = false;
    let callCount = 0;
    const makeFinalAI = (score) => ({
      providerName: "gemini",
      modelId: "gemini-3.5-flash-lite",
      async generateStructured() {
        callCount += 1;
        await new Promise((r) => setTimeout(r, score === 78 ? 10 : 30));
        return {
          success: true,
          provider: "gemini",
          model: "gemini-3.5-flash-lite",
          httpStatus: 200,
          latencyMs: 500,
          attempts: 1,
          data: { ...validFinalResponse, overall_score: score },
        };
      },
    });

    const iso1 = new InterviewOrchestrator({ aiProvider: makeFinalAI(78), store });
    const iso2 = new InterviewOrchestrator({ aiProvider: makeFinalAI(91), store });

    const [f1, f2] = await Promise.all([
      iso1.evaluateFinalSession(userId, interviewId),
      iso2.evaluateFinalSession(userId, interviewId),
    ]);

    assert.equal(f1.ok, true);
    assert.equal(f2.ok, true);
    assert.equal(f1.data.evaluation.overall_score, 78);
    assert.equal(f2.data.evaluation.overall_score, 78, "Loser must return winner's persisted score, not overwrite");
    assert.equal(f2.data.cached, true);
    assert.deepEqual(store.interviews.get(interviewId).general_performance.generation_metadata, initialMetadata);

    // C. Repeated call returns cached without calling AI
    const prevCalls = callCount;
    const f3 = await iso1.evaluateFinalSession(userId, interviewId);
    assert.equal(f3.ok, true);
    assert.equal(f3.data.cached, true);
    assert.equal(callCount, prevCalls);
  });

  await t.test("12 & 13. Exact duration boundary termination and allowFollowUps: false override", () => {
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          throw new Error("unused");
        },
      },
      store: createPostgresLikeStore(),
    });

    const baseTime = Date.parse("2026-11-25T10:00:00.000Z");

    // Exact boundary: elapsed === 30 minutes
    const exactBoundary = orchestrator.computeNextTurnDecision(
      {
        startedAtIso: "2026-11-25T10:00:00.000Z",
        durationMinutes: 30,
        maxQuestions: 5,
        currentMainQuestionNumber: 2,
        allowFollowUps: true,
        currentFollowUpCount: 0,
        nowMs: baseTime + 30 * 60_000,
      },
      "NEXT_QUESTION"
    );
    assert.equal(exactBoundary.action, "END_INTERVIEW");
    assert.equal(exactBoundary.reason, "DURATION_EXPIRED");
    assert.equal(exactBoundary.interviewShouldComplete, true);

    // allowFollowUps: false overrides AI FOLLOW_UP -> NEXT_QUESTION
    const noFollowUp = orchestrator.computeNextTurnDecision(
      {
        startedAtIso: "2026-11-25T10:00:00.000Z",
        durationMinutes: 30,
        maxQuestions: 5,
        currentMainQuestionNumber: 1,
        allowFollowUps: false,
        currentFollowUpCount: 0,
        nowMs: baseTime + 5 * 60_000,
      },
      "FOLLOW_UP"
    );
    assert.equal(noFollowUp.action, "NEXT_QUESTION");
    assert.equal(noFollowUp.overridden, true);
    assert.equal(noFollowUp.reason, "FOLLOW_UP_LIMIT_REACHED");
  });

  await t.test("14. Security: cross-user ownership check returns 403 FORBIDDEN", async () => {
    const store = createPostgresLikeStore({
      interviews: {
        [interviewId]: {
          id: interviewId,
          user_id: otherUserId,
          role: "Backend Engineer",
          interview_type: "role",
          experience_level: "mid",
          difficulty: "medium",
          status: "in_progress",
          started_at: new Date().toISOString(),
        },
      },
    });
    const orchestrator = new InterviewOrchestrator({
      aiProvider: {
        providerName: "gemini",
        modelId: "gemini-3.5-flash-lite",
        async generateStructured() {
          throw new Error("unused");
        },
      },
      store,
    });
    const res = await orchestrator.initializeInterviewQuestions(userId, { interviewId });
    assert.equal(res.ok, false);
    assert.equal(res.error.httpStatus, 403);
  });
});
