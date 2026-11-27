# MINOR — AI Interview Backend Technical Design

**Version:** 1.1  
**Status:** Approved for M1 Execution  
**Architecture:** Supabase Edge Functions (Deno 2) + PostgreSQL (RLS + Service Role) + Gemini API  
**AI Strategy:** One verified Gemini model, centralized client, multiple logical responsibilities

---

## 1. Core Objective

Transform Minor from an upfront static-batch question generator into an adaptive AI interview platform where the interviewer (**Ira**):

1. Respects the candidate's full interview configuration (role, mode, focus area, difficulty, seniority, resume/JD, profile duration, and question count).
2. Generates relevant, non-repetitive initial and adaptive questions.
3. Evaluates every submitted candidate response immediately upon submission.
4. Adapts subsequent questions and targeted follow-ups based on demonstrated knowledge.
5. Maintains authoritative interview state and context in PostgreSQL throughout the session.
6. Produces a credible, comprehensive final evaluation aligned with `InterviewResult`—with zero fabricated or mock fallback scores.

---

## 2. Logical Architecture

All AI responsibilities share **one centralized Gemini client** (`backend/supabase/functions/_shared/geminiClient.ts`) and **one verified Gemini model**.

### A. Interview Orchestrator (Application Logic)
Deterministic server-side orchestration inside Supabase Edge Functions:
- Creates and initializes interview sessions (`in_progress`).
- Loads candidate configuration, profile limits (`questions_per_session`, `interview_duration`, `allow_follow_ups`), and history.
- Enforces ownership, active session status, idempotency, question count, follow-up limits, and wall-clock duration.
- Persists candidate responses **before** invoking Gemini so no answer is ever lost.
- Triggers final evaluation and transitions state cleanly (`in_progress` → `evaluating` → `completed` | `evaluation_failed`).

### B. Question Generator
Generates Question 1 on initialization (`generate-interview-questions`), and adaptive main or follow-up questions during live turns (`submit-interview-turn`).
Context considered:
- Mode (`role` | `resume`), focus area (`comprehensive` | `technical` | `behavioral` | `system_design`), difficulty (`easy` | `medium` | `hard`), seniority (`entry` | `junior` | `mid` | `senior` | `lead`), target role, skills, job description, and parsed resume.
- Prior questions across recent sessions and the current session (anti-repetition).
- Prior candidate answers, evaluations, knowledge gaps, and remaining time/questions.

### C. Live Turn Evaluator + Adaptive Planner (Single Combined Call)
To eliminate multi-round-trip latency between candidate turns, `submit-interview-turn` uses **one Gemini structured JSON call** to:
1. Evaluate the submitted answer (correctness, depth, problem-solving, communication, clarity, knowledge gaps, concise feedback).
2. Recommend the next turn action (`FOLLOW_UP` | `NEXT_QUESTION` | `CHANGE_TOPIC` | `END_INTERVIEW`) and, unless ending, generate the next adaptive question or targeted follow-up directly in the same response.

The backend orchestrator validates the model's recommendation and **overrides it whenever interview limits apply** (e.g., max follow-ups reached, main question limit reached, or duration expired).

### D. Final Evaluator (`evaluate-interview-session`)
Evaluates the complete interview after the final turn:
- Inspects the full ordered transcript (all main questions, follow-ups, candidate responses, durations, and per-turn evaluations) rather than blindly averaging provisional scores.
- Produces the authoritative final assessment matching the `InterviewResult` UI contract (`frontend/src/features/results/types/results.ts`).

---

## 3. Gemini Integration & Safeguards

### Model Strategy
- Use **one verified Gemini model** supporting `generateContent`, `system_instruction`, and `responseMimeType: "application/json"` + `responseSchema`.
- Candidate identifier (`gemini-3.8-flash` or another available model) **must be verified via `GET /v1beta/models` against the active Google AI Studio `GEMINI_API_KEY`** before locking M1 configuration.

### Integration Requirements
- `GEMINI_API_KEY` lives exclusively in Supabase Edge Function secrets (never in frontend or Git).
- Centralized REST client in `backend/supabase/functions/_shared/geminiClient.ts` using native `fetch()` (dependency-free for Deno Edge Runtime and Node.js unit testing).
- Explicit `system_instruction` separated from user/session context payload.
- Structured JSON output enforced via `generationConfig.responseMimeType = "application/json"` and `generationConfig.responseSchema`.
- Runtime schema validation rejects malformed, out-of-range, or incomplete responses before persistence.
- Bounded per-request timeouts (`AbortSignal.timeout`), controlled retries on transient `429`/`503`/timeout errors, fail-fast on `400`/`401`/`403`/`404`.
- Safe logging (request metadata, latency, status, error codes only—never API keys or raw sensitive candidate payloads).

---

## 4. Safeguards & Session Limits

### Safeguard A — Never Lose a Submitted Answer
`submit-interview-turn` must execute strictly in this order:
1. Authenticate user, validate session ownership, and verify `interviews.status = 'in_progress'`.
2. **Idempotency check:** If `candidate_response` is already persisted (or an identical `turn_id` / `question_id` was already evaluated), return the persisted turn state without duplicating rows or re-charging Gemini.
3. **Persist `candidate_response` and `transcript_lines` first** in PostgreSQL before any Gemini request.
4. Invoke Gemini for turn evaluation + next question generation.
5. If Gemini fails, return an explicit retryable error (`502`/`503`/`504`) while keeping `candidate_response` intact in PostgreSQL.
6. On Gemini success, persist the turn evaluation and (if continuing) the next question row, then return the result.

### Safeguard B — Explicit Question Count & Follow-Up Limits
- **Configured question count** = number of **main questions** only (sourced from session config / `profiles.questions_per_session`, bounded sensibly e.g. `3–10`).
- **Follow-ups** = maximum **2 follow-ups per main question**; **0 follow-ups** if `profiles.allow_follow_ups = false`.
- Follow-ups **do not consume** the main question count.
- **Interview duration** (`profiles.interview_duration`, e.g. `15–60` minutes) is an absolute wall-clock ceiling measured against `interviews.started_at`.
- **The backend decides** when to transition to interview completion (`END_INTERVIEW`).

---

## 5. Authoritative Backend API Operations

| Edge Function / Access | Responsibility |
|---|---|
| `generate-interview-questions` | Authenticate user, resolve config + profile limits, create `interviews` session (`in_progress`), generate **Question 1** (`question_number = 1`), persist & return session + Q1. |
| `submit-interview-turn` | Authenticate user, persist `candidate_response` first, evaluate answer + generate next adaptive question/follow-up in one Gemini call, enforce limits, persist evaluation + next question (or signal completion). |
| `evaluate-interview-session` | Transition `status` to `'evaluating'`, load complete transcript & turn evaluations, run Final Evaluator Gemini call, atomically persist final scores/feedback & set `status = 'completed'` (or `'evaluation_failed'` on error for safe retry). |
| Direct PostgreSQL + RLS (`SELECT`) | Results Page and Dashboard read persisted records directly via authenticated Supabase client. Zero mock fallbacks (`mockResults.ts` / `80` / `85` removed from real session paths). |

---

## 6. Aligned AI Response Contracts

All schemas are implemented as TypeScript types and runtime validators in `backend/supabase/functions/_shared/`.

### A. Initial Question Generation (`generate-interview-questions`)
```json
{
  "question": "Explain how B-Tree indexing works in PostgreSQL and when an index can hurt write throughput.",
  "category": "technical",
  "difficulty": "medium",
  "intent": "Assess understanding of database index internals and read/write trade-offs",
  "expected_topics": ["B-Tree structure", "Read speedup", "Write amplification / maintenance overhead"],
  "time_limit_seconds": 180
}
```
*(Note: `category` maps to DB/UI values `'technical' | 'system_design' | 'behavioral'`; topic domain is captured in `intent` / `expected_topics`.)*

### B. Combined Live Turn Evaluation + Next Question (`submit-interview-turn`)
```json
{
  "evaluation": {
    "score": 78,
    "status": "Meets Expectations",
    "category_scores": {
      "answer_correctness": 85,
      "technical_depth": 70,
      "problem_solving": 80,
      "communication": 75,
      "delivery_confidence": 75,
      "clarity": 78
    },
    "strengths": ["Explained B-Tree lookup complexity accurately"],
    "improvements": ["Elaborate on WAL amplification and page splits during heavy inserts"],
    "short_feedback": "Accurate core explanation with room for deeper write-path trade-offs.",
    "evaluator_feedback": "You explained B-Tree read lookups clearly. To strengthen this answer, discuss page splits and write amplification on indexed columns.",
    "knowledge_gaps": ["Index maintenance overhead on writes"]
  },
  "decision": {
    "recommended_next_action": "FOLLOW_UP",
    "recommended_focus": "Index write performance and composite column ordering",
    "transition_acknowledgement": "Good overview of read lookups. Let's dig into the write path."
  },
  "next_question": {
    "question": "What happens to insert latency and disk pages if a table has six secondary B-Tree indexes during a bulk write?",
    "category": "technical",
    "difficulty": "medium",
    "intent": "Probe knowledge of write amplification and page splits",
    "expected_topics": ["Index update per insert", "Page splits", "Buffer pool / WAL overhead"],
    "time_limit_seconds": 180
  }
}
```
*(When the backend reaches the final main question or duration limit, `next_question` is omitted/ignored and the response signals `interview_should_complete: true`.)*

### C. Final Evaluation (`evaluate-interview-session` → Aligned with `InterviewResult`)
```json
{
  "overall_score": 78,
  "ai_summary": "Demonstrated solid fundamentals in backend APIs and data structures, with opportunities to deepen distributed concurrency and write-path database reasoning.",
  "general_performance": {
    "answerCorrectness": 82,
    "communication": 84,
    "clarity": 80,
    "deliveryConfidence": 74,
    "problemSolving": 76,
    "technicalDepth": 74
  },
  "role_specific_metrics": [
    { "name": "Database Internals", "score": 76 },
    { "name": "API Architecture", "score": 84 }
  ],
  "strong_domains": [
    {
      "domain": "API Design & Idempotency",
      "explanation": "Clearly articulated request deduplication and transactional consistency.",
      "evidence": "In Q02, explained idempotency keys backed by unique DB constraints."
    }
  ],
  "focus_areas": [
    {
      "domain": "Database Write Amplification",
      "level": "Focus Area",
      "explanation": "Missed secondary index maintenance costs under high write volume.",
      "evidence": "In Q01 follow-up, omitted page splits and WAL overhead."
    }
  ],
  "preparation_focus": [
    {
      "category": "Database Internals",
      "leadInText": "Strengthen understanding of storage engine write paths and indexing trade-offs.",
      "bulletPoints": [
        "Compare B-Tree page splits vs. LSM-Tree compaction",
        "Practice analyzing composite index selectivity and covering indexes"
      ]
    }
  ]
}
```

---

## 7. Database Schema & Persistence Plan (Deferred to M2–M5)

Inspect and reuse `public.profiles`, `public.interviews`, and `public.interview_questions`. Planned non-destructive migrations in M2–M5 will:
1. **Expand `interviews.status` CHECK constraint**: `('in_progress', 'evaluating', 'completed', 'evaluation_failed', 'cancelled')`, and update `cancel_interview(UUID)` RPC accordingly.
2. **Add session configuration & evaluation metadata columns on `interviews`**: `max_questions INT`, `duration_minutes INT`, `allow_follow_ups BOOLEAN`, `evaluation_error TEXT`.
3. **Add turn tracking on `interview_questions`**: `parent_question_id UUID`, `follow_up_index INT DEFAULT 0`, `intent TEXT`, `expected_topics JSONB`, plus `UNIQUE (interview_id, question_number)`.
4. **Fix frontend results/dashboard readers** (`results.ts` and `dashboard.ts`):
   - Remove queries to non-existent `interview_metrics` and `interview_domain_scores`.
   - Read `q.candidate_response` instead of `q.answer`.
   - Read `general_performance`, `role_specific_metrics`, `strong_domains`, `focus_areas`, and `preparation_focus` from `public.interviews` (or `general_performance` JSONB).
   - Remove unauthorized client-side `UPDATE` on `interviews` from `results.ts`—all final writes happen inside `evaluate-interview-session` using `SUPABASE_SERVICE_ROLE_KEY`.
   - Remove silent mock score fallbacks (`78`, `80`, `85`) for real sessions.

---

## 8. Implementation Milestones

- **M1 — Gemini Foundation *(Current — No UI, DB schema, or interview lifecycle changes)***
  1. Technical design updated to v1.1 (this document).
  2. Verify available Gemini models via `GET /v1beta/models` using the actual `GEMINI_API_KEY`.
  3. Build centralized Gemini client (`backend/supabase/functions/_shared/geminiClient.ts`) with `system_instruction`, `responseSchema`, bounded timeouts, controlled retries, and safe logging.
  4. Build dependency-free runtime response validation (`backend/supabase/functions/_shared/validators.ts`).
  5. Unit test valid structured responses, malformed JSON, incomplete schemas, timeouts, `429` rate limits, `503` overload, and `401`/`403`/`400` fast-fail paths.
- **M2 — Initial Question Generation Refactor** (`generate-interview-questions` generates Q1 using centralized client + profile settings).
- **M3 — Live Answer Evaluation Contract & Prompting** (evaluator prompt + schema validation + quality test cases).
- **M4 — Adaptive Turn Engine** (DB migration + `submit-interview-turn` + `InterviewRoom` integration).
- **M5 — Final Evaluation & Results/Dashboard Reconciliation** (`evaluate-interview-session` + fix `results.ts` and `dashboard.ts` + remove mock fallbacks).
- **M6 — End-to-End Validation & Regression Suite**.

