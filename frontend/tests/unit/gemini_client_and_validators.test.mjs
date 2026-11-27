import test from "node:test";
import assert from "node:assert/strict";
import {
  validateQuestionItem,
  validateGeneratedQuestions,
  validateTurnEvaluation,
  validateFinalEvaluation,
  GEMINI_SCHEMAS,
} from "../../../backend/supabase/functions/_shared/validators.ts";
import {
  GeminiClient,
} from "../../../backend/supabase/functions/_shared/geminiClient.ts";

test("Validators Module Suite", async (t) => {
  await t.test("1. validateQuestionItem validates valid question structure", () => {
    const raw = {
      question: "Explain the internal structure of PostgreSQL B-Tree indexes.",
      category: "technical",
      difficulty: "medium",
      intent: "Assess indexing knowledge",
      expected_topics: ["B-Tree", "Page splits", "WAL"],
      time_limit_seconds: 180,
    };
    const res = validateQuestionItem(raw);
    assert.equal(res.success, true);
    assert.equal(res.data?.question, raw.question);
    assert.equal(res.data?.category, "technical");
    assert.equal(res.data?.difficulty, "medium");
    assert.equal(res.data?.time_limit_seconds, 180);
    assert.deepEqual(res.data?.expected_topics, ["B-Tree", "Page splits", "WAL"]);
  });

  await t.test("2. validateQuestionItem rejects short or missing question text", () => {
    const resEmpty = validateQuestionItem({ question: "   " });
    assert.equal(resEmpty.success, false);
    assert.match((resEmpty.errors || [])[0], /at least 10 characters/);

    const resShort = validateQuestionItem({ question: "Too short" });
    assert.equal(resShort.success, false);
    assert.match((resShort.errors || [])[0], /at least 10 characters/);
  });

  await t.test("3. validateQuestionItem falls back to default category and difficulty", () => {
    const raw = {
      question: "How do you handle schema migrations in high-availability systems?",
      category: "invalid_category",
      difficulty: "super_hard",
      time_limit_seconds: 99999, // Out of bounds: should clamp to 600
    };
    const res = validateQuestionItem(raw, "hard", "system_design");
    assert.equal(res.success, true);
    assert.equal(res.data?.category, "system_design");
    assert.equal(res.data?.difficulty, "hard");
    assert.equal(res.data?.time_limit_seconds, 600);
  });

  await t.test("4. validateGeneratedQuestions validates question array and rejects empty array", () => {
    const valid = {
      questions: [
        {
          question: "Describe your approach to designing a real-time event streaming pipeline.",
          category: "system_design",
          difficulty: "hard",
          time_limit_seconds: 240,
        },
      ],
    };
    const resValid = validateGeneratedQuestions(valid);
    assert.equal(resValid.success, true);
    assert.equal(resValid.data?.questions.length, 1);

    const empty = { questions: [] };
    const resEmpty = validateGeneratedQuestions(empty);
    assert.equal(resEmpty.success, false);
    assert.match((resEmpty.errors || [])[0], /cannot be empty/);
  });

  await t.test("5. validateTurnEvaluation validates structured turn payload", () => {
    const raw = {
      evaluation: {
        score: 82,
        status: "Exceeds Expectations",
        category_scores: {
          answer_correctness: 85,
          technical_depth: 80,
          problem_solving: 85,
          communication: 80,
          delivery_confidence: 75,
          clarity: 85,
        },
        strengths: ["Clear explanation of consensus"],
        improvements: ["Mention leader election edge cases"],
        short_feedback: "Solid distributed systems reasoning.",
        evaluator_feedback: "Strong grasp of Raft consensus protocol.",
        knowledge_gaps: ["Log compaction details"],
      },
      decision: {
        recommended_next_action: "FOLLOW_UP",
        recommended_focus: "Log replication and compaction",
        transition_acknowledgement: "Good point on quorum. Let's look closer at state machine application.",
      },
      next_question: {
        question: "How does Raft handle a network partition where the leader is isolated with a minority?",
        category: "technical",
        difficulty: "hard",
        time_limit_seconds: 180,
      },
    };

    const res = validateTurnEvaluation(raw);
    assert.equal(res.success, true);
    assert.equal(res.data?.evaluation.score, 82);
    assert.equal(res.data?.evaluation.category_scores.answer_correctness, 85);
    assert.equal(res.data?.decision.recommended_next_action, "FOLLOW_UP");
    assert.equal(res.data?.next_question?.category, "technical");
  });

  await t.test("6. validateTurnEvaluation rejects invalid scores and missing critical evaluation fields", () => {
    const rawInvalidScore = {
      evaluation: {
        score: 150, // Invalid: exceeds 100
        status: "Exceeds Expectations",
        category_scores: {
          answer_correctness: 80,
          technical_depth: 80,
          problem_solving: 80,
          communication: 80,
          delivery_confidence: 80,
          clarity: 80,
        },
        short_feedback: "Great job.",
        evaluator_feedback: "Detailed answer.",
      },
      decision: {
        recommended_next_action: "NEXT_QUESTION",
      },
    };

    const res1 = validateTurnEvaluation(rawInvalidScore);
    assert.equal(res1.success, false);
    assert.ok(res1.errors?.some((e) => e.includes("evaluation.score")));

    const rawMissingFields = {
      evaluation: {
        score: 85,
        status: "Meets Expectations",
        // Missing category_scores entirely
        short_feedback: "Good.",
      },
      decision: {
        recommended_next_action: "INVALID_ACTION",
      },
    };

    const res2 = validateTurnEvaluation(rawMissingFields);
    assert.equal(res2.success, false);
    assert.ok(res2.errors?.some((e) => e.includes("category_scores")));
    assert.ok(res2.errors?.some((e) => e.includes("recommended_next_action")));
  });

  await t.test("7. validateFinalEvaluation validates comprehensive results contract", () => {
    const raw = {
      overall_score: 84,
      ai_summary: "Strong candidate across backend APIs and data modeling.",
      general_performance: {
        answerCorrectness: 88,
        communication: 80,
        clarity: 82,
        deliveryConfidence: 78,
        problemSolving: 85,
        technicalDepth: 82,
      },
      role_specific_metrics: [
        { name: "Distributed Systems", score: 85 },
        { name: "Database Engineering", score: 82 },
      ],
      strong_domains: [
        {
          domain: "Consensus Protocols",
          explanation: "Accurately described quorum consensus",
          evidence: "In Q01 explained Raft majority rules",
        },
      ],
      focus_areas: [
        {
          domain: "Memory Management",
          level: "Focus Area",
          explanation: "Could elaborate on GC pause mitigation",
          evidence: "In Q02 omitted generational GC mechanics",
        },
      ],
      preparation_focus: [
        {
          category: "Runtime Internals",
          leadInText: "Deepen understanding of garbage collection heuristics.",
          bulletPoints: ["Read V8 garbage collection internals", "Benchmark memory allocation"],
        },
      ],
    };

    const res = validateFinalEvaluation(raw);
    assert.equal(res.success, true);
    assert.equal(res.data?.overall_score, 84);
    assert.equal(res.data?.general_performance.answerCorrectness, 88);
    assert.equal(res.data?.role_specific_metrics.length, 2);
    assert.equal(res.data?.strong_domains.length, 1);
  });

  await t.test("8. GEMINI_SCHEMAS definitions are valid object schemas", () => {
    assert.equal(GEMINI_SCHEMAS.questionGeneration.type, "OBJECT");
    assert.equal(GEMINI_SCHEMAS.turnEvaluation.type, "OBJECT");
    assert.equal(GEMINI_SCHEMAS.finalEvaluation.type, "OBJECT");
    assert.ok(GEMINI_SCHEMAS.questionGeneration.properties.questions);
  });
});

test("GeminiClient Unit & Resiliency Suite", async (t) => {
  const dummyApiKey = "test-ai-key-123456789";

  await t.test("1. Returns structured error immediately if API key is missing", async () => {
    const client = new GeminiClient({ apiKey: "", fetchFn: async () => new Response() });
    const res = await client.generateStructured({
      prompt: "Generate a question",
    });
    assert.equal(res.success, false);
    assert.equal(res.error?.code, "AI_AUTH_ERROR");
    assert.equal(res.attempts, 0);
  });

  await t.test("2. Successful response with systemInstruction and structured schema parsing", async () => {
    let capturedUrl = "";
    let capturedBody = {};

    const mockFetch = async (url, init) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      questions: [
                        {
                          question: "What are the trade-offs of using optimistic concurrency control in high-write databases?",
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
    };

    const client = new GeminiClient({
      apiKey: dummyApiKey,
      model: "gemini-3.8-flash",
      fetchFn: mockFetch,
    });

    const res = await client.generateStructured({
      prompt: "Generate 1 question for Senior Backend Engineer",
      systemInstruction: "You are Ira, expert technical interviewer.",
      responseSchema: GEMINI_SCHEMAS.questionGeneration,
      validator: validateGeneratedQuestions,
    });

    assert.equal(res.success, true);
    assert.equal(res.model, "gemini-3.8-flash");
    assert.ok(capturedUrl.includes("gemini-3.8-flash:generateContent"));
    assert.equal(capturedBody.system_instruction?.parts?.[0]?.text, "You are Ira, expert technical interviewer.");
    assert.equal(capturedBody.generationConfig?.responseMimeType, "application/json");
    assert.ok(capturedBody.generationConfig?.responseSchema);
    assert.equal(res.data?.questions.length, 1);
    assert.equal(res.attempts, 1);
  });

  await t.test("3. Permanent auth failure (HTTP 401/403) fails fast without retrying", async () => {
    let callCount = 0;
    const mockFetch = async () => {
      callCount += 1;
      return {
        ok: false,
        status: 401,
        text: async () => "API key not valid. Please pass a valid API key.",
      };
    };

    const client = new GeminiClient({
      apiKey: dummyApiKey,
      model: "gemini-3.8-flash",
      maxRetries: 3,
      fetchFn: mockFetch,
    });

    const res = await client.generateStructured({
      prompt: "Hello",
    });

    assert.equal(res.success, false);
    assert.equal(res.error?.code, "AI_AUTH_ERROR");
    assert.equal(res.error?.status, 401);
    // MUST NOT RETRY on 401
    assert.equal(callCount, 1);
    assert.equal(res.attempts, 1);
  });

  await t.test("4. Bad request format (HTTP 400) fails fast without retrying", async () => {
    let callCount = 0;
    const mockFetch = async () => {
      callCount += 1;
      return {
        ok: false,
        status: 400,
        text: async () => "Invalid JSON payload or unsupported schema parameter",
      };
    };

    const client = new GeminiClient({
      apiKey: dummyApiKey,
      model: "gemini-3.8-flash",
      maxRetries: 2,
      fetchFn: mockFetch,
    });

    const res = await client.generateStructured({
      prompt: "Generate question",
    });

    assert.equal(res.success, false);
    assert.equal(res.error?.code, "BAD_REQUEST");
    assert.equal(res.error?.status, 400);
    // MUST NOT RETRY on 400
    assert.equal(callCount, 1);
  });

  await t.test("5. Model not found (HTTP 404) fails fast with clear error code", async () => {
    let callCount = 0;
    const mockFetch = async () => {
      callCount += 1;
      return {
        ok: false,
        status: 404,
        text: async () => "models/unknown-model is not found for API version v1beta",
      };
    };

    const client = new GeminiClient({
      apiKey: dummyApiKey,
      model: "gemini-unknown-model",
      maxRetries: 2,
      fetchFn: mockFetch,
    });

    const res = await client.generateStructured({
      prompt: "Generate question",
    });

    assert.equal(res.success, false);
    assert.equal(res.error?.code, "MODEL_NOT_FOUND");
    assert.equal(res.error?.status, 404);
    assert.equal(callCount, 1);
  });

  await t.test("6. HTTP 429 rate limit triggers exponential retries and succeeds on subsequent attempt", async () => {
    let callCount = 0;
    const mockFetch = async () => {
      callCount += 1;
      if (callCount === 1) {
        return {
          ok: false,
          status: 429,
          text: async () => "Resource has been exhausted (e.g. check quota)",
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      questions: [
                        {
                          question: "How do you mitigate cascading failures in a microservices architecture?",
                          category: "system_design",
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
    };

    const client = new GeminiClient({
      apiKey: dummyApiKey,
      model: "gemini-3.8-flash",
      maxRetries: 2,
      fetchFn: mockFetch,
    });

    const res = await client.generateStructured({
      prompt: "Generate question",
      validator: validateGeneratedQuestions,
    });

    assert.equal(res.success, true);
    assert.equal(callCount, 2);
    assert.equal(res.attempts, 2);
    assert.equal(res.data?.questions[0].category, "system_design");
  });

  await t.test("7. HTTP 503 high demand triggers retries and returns clean error if exhausted", async () => {
    let callCount = 0;
    const mockFetch = async () => {
      callCount += 1;
      return {
        ok: false,
        status: 503,
        text: async () => "The model is overloaded. Please try again later.",
      };
    };

    const client = new GeminiClient({
      apiKey: dummyApiKey,
      model: "gemini-3.8-flash",
      maxRetries: 1,
      fetchFn: mockFetch,
    });

    const res = await client.generateStructured({
      prompt: "Generate question",
    });

    assert.equal(res.success, false);
    assert.equal(res.error?.code, "AI_UNAVAILABLE");
    assert.equal(res.error?.status, 503);
    assert.equal(callCount, 2); // 1 initial + 1 retry
  });

  await t.test("8. Request timeout (AbortSignal / TimeoutError) triggers retry and returns 504 on exhaustion", async () => {
    let callCount = 0;
    const mockFetch = async () => {
      callCount += 1;
      const timeoutErr = new Error("The operation was aborted due to timeout");
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    };

    const client = new GeminiClient({
      apiKey: dummyApiKey,
      model: "gemini-3.8-flash",
      timeoutMs: 100,
      maxRetries: 1,
      fetchFn: mockFetch,
    });

    const res = await client.generateStructured({
      prompt: "Generate question",
    });

    assert.equal(res.success, false);
    assert.equal(res.error?.code, "AI_TIMEOUT");
    assert.equal(res.error?.status, 504);
    assert.equal(callCount, 2);
  });

  await t.test("9. Malformed JSON syntax or markdown fences are handled cleanly", async () => {
    let callCount = 0;
    const mockFetch = async () => {
      callCount += 1;
      if (callCount === 1) {
        // First attempt returns malformed syntax
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: "Invalid { json syntax" }] } }],
          }),
        };
      }
      // Second attempt returns markdown-fenced valid JSON
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```json\n{"questions": [{"question": "Explain database connection pooling mechanics.", "category": "technical", "difficulty": "medium", "time_limit_seconds": 180}]}\n```',
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    const client = new GeminiClient({
      apiKey: dummyApiKey,
      model: "gemini-3.8-flash",
      maxRetries: 2,
      fetchFn: mockFetch,
    });

    const res = await client.generateStructured({
      prompt: "Generate question",
      validator: validateGeneratedQuestions,
    });

    assert.equal(res.success, true);
    assert.equal(callCount, 2);
    assert.equal(res.data?.questions[0].question, "Explain database connection pooling mechanics.");
  });

  await t.test("10. Environment variable configuration priority works correctly", () => {
    const originalEnvModel = process.env.GEMINI_MODEL;
    const originalPrimaryModel = process.env.GEMINI_PRIMARY_MODEL;

    try {
      delete process.env.GEMINI_MODEL;
      delete process.env.GEMINI_PRIMARY_MODEL;

      // Default when nothing set
      const cDefault = new GeminiClient({ apiKey: dummyApiKey });
      assert.equal(cDefault.getModel(), "gemini-3.5-flash-lite");

      // GEMINI_PRIMARY_MODEL set
      process.env.GEMINI_PRIMARY_MODEL = "gemini-custom-primary";
      const cPrimary = new GeminiClient({ apiKey: dummyApiKey });
      assert.equal(cPrimary.getModel(), "gemini-custom-primary");

      // GEMINI_MODEL overrides GEMINI_PRIMARY_MODEL
      process.env.GEMINI_MODEL = "gemini-custom-override";
      const cModel = new GeminiClient({ apiKey: dummyApiKey });
      assert.equal(cModel.getModel(), "gemini-custom-override");

      // Explicit constructor option overrides env
      const cExplicit = new GeminiClient({ apiKey: dummyApiKey, model: "gemini-3.8-flash" });
      assert.equal(cExplicit.getModel(), "gemini-3.8-flash");
    } finally {
      process.env.GEMINI_MODEL = originalEnvModel;
      process.env.GEMINI_PRIMARY_MODEL = originalPrimaryModel;
    }
  });
});
