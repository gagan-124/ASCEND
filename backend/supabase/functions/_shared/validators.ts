/**
 * Centralized, dependency-free runtime validators and schemas for structured AI generation.
 * Compatible with Deno 2 Edge Runtime and Node.js (pure TypeScript, zero external dependencies).
 */

export interface GeneratedQuestionItem {
  question: string;
  category: "technical" | "system_design" | "behavioral";
  difficulty: "easy" | "medium" | "hard";
  intent?: string;
  expected_topics?: string[];
  time_limit_seconds: number;
}

export interface GeneratedQuestionsPayload {
  questions: GeneratedQuestionItem[];
}

export interface TurnEvaluationCategoryScores {
  answer_correctness: number;
  technical_depth: number;
  problem_solving: number;
  communication: number;
  delivery_confidence: number;
  clarity: number;
}

export interface TurnEvaluation {
  score: number;
  status: string;
  category_scores: TurnEvaluationCategoryScores;
  strengths: string[];
  improvements: string[];
  short_feedback: string;
  evaluator_feedback: string;
  knowledge_gaps: string[];
}

export interface TurnDecision {
  recommended_next_action: "FOLLOW_UP" | "NEXT_QUESTION" | "CHANGE_TOPIC" | "END_INTERVIEW";
  recommended_focus?: string;
  transition_acknowledgement?: string;
}

export interface TurnEvaluationPayload {
  evaluation: TurnEvaluation;
  decision: TurnDecision;
  next_question?: GeneratedQuestionItem | null;
}

export interface FinalEvaluationDomainItem {
  domain: string;
  explanation: string;
  evidence: string;
}

export interface FinalEvaluationFocusAreaItem {
  domain: string;
  level: string;
  explanation: string;
  evidence: string;
}

export interface FinalEvaluationPreparationFocusItem {
  category: string;
  leadInText: string;
  bulletPoints: string[];
}

export interface FinalEvaluationGeneralPerformance {
  answerCorrectness: number;
  communication: number;
  clarity: number;
  deliveryConfidence: number;
  problemSolving: number;
  technicalDepth: number;
}

export interface FinalEvaluationPayload {
  overall_score: number;
  ai_summary: string;
  general_performance: FinalEvaluationGeneralPerformance;
  role_specific_metrics: Array<{ name: string; score: number }>;
  strong_domains: FinalEvaluationDomainItem[];
  focus_areas: FinalEvaluationFocusAreaItem[];
  preparation_focus: FinalEvaluationPreparationFocusItem[];
}

export interface ValidationResult<T> {
  success: boolean;
  data?: T;
  errors?: string[];
}

/**
 * Validates a single question item.
 */
export function validateQuestionItem(
  raw: unknown,
  fallbackDifficulty: "easy" | "medium" | "hard" = "medium",
  defaultCategory: "technical" | "system_design" | "behavioral" = "technical"
): ValidationResult<GeneratedQuestionItem> {
  if (typeof raw !== "object" || raw === null) {
    return { success: false, errors: ["Question item must be a non-null object"] };
  }

  const item = raw as Record<string, unknown>;
  const errors: string[] = [];

  const rawQuestion = typeof item.question === "string" ? item.question.trim() : "";
  if (!rawQuestion || rawQuestion.length < 10) {
    errors.push("Field 'question' must be a non-empty string of at least 10 characters");
  }

  const validCategories = ["technical", "system_design", "behavioral"] as const;
  let category: "technical" | "system_design" | "behavioral" = defaultCategory;
  if (typeof item.category === "string" && (validCategories as readonly string[]).includes(item.category)) {
    category = item.category as "technical" | "system_design" | "behavioral";
  }

  const validDifficulties = ["easy", "medium", "hard"] as const;
  let difficulty: "easy" | "medium" | "hard" = fallbackDifficulty;
  if (typeof item.difficulty === "string" && (validDifficulties as readonly string[]).includes(item.difficulty)) {
    difficulty = item.difficulty as "easy" | "medium" | "hard";
  }

  let timeLimitSeconds = 180;
  if (typeof item.time_limit_seconds === "number" && !Number.isNaN(item.time_limit_seconds)) {
    timeLimitSeconds = Math.max(30, Math.min(600, Math.floor(item.time_limit_seconds)));
  }

  const intent = typeof item.intent === "string" ? item.intent.trim() : undefined;
  let expectedTopics: string[] | undefined = undefined;
  if (Array.isArray(item.expected_topics)) {
    expectedTopics = item.expected_topics
      .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      .map((t) => t.trim());
  }

  if (errors.length > 0) {
    return { success: false, errors };
  }

  return {
    success: true,
    data: {
      question: rawQuestion,
      category,
      difficulty,
      intent,
      expected_topics: expectedTopics,
      time_limit_seconds: timeLimitSeconds,
    },
  };
}

/**
 * Validates initial question batch / single question generation response.
 */
export function validateGeneratedQuestions(
  raw: unknown,
  fallbackDifficulty: "easy" | "medium" | "hard" = "medium"
): ValidationResult<GeneratedQuestionsPayload> {
  if (typeof raw !== "object" || raw === null) {
    return { success: false, errors: ["Response must be a non-null object"] };
  }

  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.questions)) {
    return { success: false, errors: ["Response missing required 'questions' array"] };
  }

  if (obj.questions.length === 0) {
    return { success: false, errors: ["The 'questions' array cannot be empty"] };
  }

  const validatedQuestions: GeneratedQuestionItem[] = [];
  const errors: string[] = [];

  for (let idx = 0; idx < obj.questions.length; idx++) {
    const res = validateQuestionItem(obj.questions[idx], fallbackDifficulty);
    if (!res.success || !res.data) {
      errors.push(`Question[${idx}]: ${(res.errors || []).join(", ")}`);
    } else {
      validatedQuestions.push(res.data);
    }
  }

  if (validatedQuestions.length === 0) {
    return { success: false, errors: errors.length > 0 ? errors : ["No valid questions found"] };
  }

  return {
    success: true,
    data: { questions: validatedQuestions },
  };
}

/**
 * Validates a numerical score strictly between min and max (inclusive).
 * Returns undefined if invalid rather than silently fabricating a score.
 */
function validateScore(val: unknown, min: number = 0, max: number = 100): number | null {
  if (typeof val === "number" && !Number.isNaN(val) && Number.isFinite(val)) {
    const rounded = Math.round(val);
    if (rounded >= min && rounded <= max) {
      return rounded;
    }
  }
  return null;
}

function sanitizeStringList(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
  }
  return [];
}

/**
 * Validates live turn evaluation and adaptive next question response.
 * Rejects malformed evaluation responses with explicit errors.
 * No silent score clamping or silent defaulting of missing critical fields.
 */
export function validateTurnEvaluation(raw: unknown): ValidationResult<TurnEvaluationPayload> {
  if (typeof raw !== "object" || raw === null) {
    return { success: false, errors: ["Response must be a non-null object"] };
  }

  const obj = raw as Record<string, unknown>;
  const errors: string[] = [];

  if (typeof obj.evaluation !== "object" || obj.evaluation === null) {
    errors.push("Missing or invalid 'evaluation' object");
  }

  if (typeof obj.decision !== "object" || obj.decision === null) {
    errors.push("Missing or invalid 'decision' object");
  }

  if (errors.length > 0) {
    return { success: false, errors };
  }

  const rawEval = obj.evaluation as Record<string, unknown>;
  const overallScore = validateScore(rawEval.score);
  if (overallScore === null) {
    errors.push("Field 'evaluation.score' must be an integer between 0 and 100");
  }

  const rawStatus = typeof rawEval.status === "string" ? rawEval.status.trim() : "";
  if (!rawStatus) {
    errors.push("Field 'evaluation.status' must be a non-empty string");
  }

  if (typeof rawEval.category_scores !== "object" || rawEval.category_scores === null) {
    errors.push("Missing required 'evaluation.category_scores' object");
  }

  const rawCatScores = (rawEval.category_scores as Record<string, unknown>) || {};
  const requiredCategoryScores = [
    "answer_correctness",
    "technical_depth",
    "problem_solving",
    "communication",
    "delivery_confidence",
    "clarity",
  ] as const;

  const categoryScores: Partial<TurnEvaluationCategoryScores> = {};
  for (const cat of requiredCategoryScores) {
    const scoreVal = validateScore(rawCatScores[cat]);
    if (scoreVal === null) {
      errors.push(`Category score '${cat}' must be an integer between 0 and 100`);
    } else {
      categoryScores[cat] = scoreVal;
    }
  }

  const strengths = sanitizeStringList(rawEval.strengths);
  const improvements = sanitizeStringList(rawEval.improvements);
  const knowledgeGaps = sanitizeStringList(rawEval.knowledge_gaps);

  const shortFeedback = typeof rawEval.short_feedback === "string" ? rawEval.short_feedback.trim() : "";
  if (!shortFeedback) {
    errors.push("Field 'evaluation.short_feedback' must be a non-empty string");
  }

  const evaluatorFeedback = typeof rawEval.evaluator_feedback === "string" ? rawEval.evaluator_feedback.trim() : "";
  if (!evaluatorFeedback) {
    errors.push("Field 'evaluation.evaluator_feedback' must be a non-empty string");
  }

  const rawDec = obj.decision as Record<string, unknown>;
  const validActions = ["FOLLOW_UP", "NEXT_QUESTION", "CHANGE_TOPIC", "END_INTERVIEW"] as const;
  const rawAction = typeof rawDec.recommended_next_action === "string" ? rawDec.recommended_next_action.trim() : "";
  if (!validActions.includes(rawAction as (typeof validActions)[number])) {
    errors.push(
      `Field 'decision.recommended_next_action' must be one of: ${validActions.join(", ")} (received: "${rawAction}")`
    );
  }

  let nextQuestion: GeneratedQuestionItem | null = null;
  if (obj.next_question !== undefined && obj.next_question !== null) {
    const qRes = validateQuestionItem(obj.next_question);
    if (!qRes.success || !qRes.data) {
      errors.push(`Field 'next_question' is invalid: ${(qRes.errors || []).join(", ")}`);
    } else {
      nextQuestion = qRes.data;
    }
  }

  if (errors.length > 0) {
    return { success: false, errors };
  }

  return {
    success: true,
    data: {
      evaluation: {
        score: overallScore!,
        status: rawStatus,
        category_scores: categoryScores as TurnEvaluationCategoryScores,
        strengths,
        improvements,
        short_feedback: shortFeedback,
        evaluator_feedback: evaluatorFeedback,
        knowledge_gaps: knowledgeGaps,
      },
      decision: {
        recommended_next_action: rawAction as (typeof validActions)[number],
        recommended_focus: typeof rawDec.recommended_focus === "string" ? rawDec.recommended_focus.trim() : undefined,
        transition_acknowledgement:
          typeof rawDec.transition_acknowledgement === "string"
            ? rawDec.transition_acknowledgement.trim()
            : undefined,
      },
      next_question: nextQuestion,
    },
  };
}

/**
 * Validates final evaluation payload matching InterviewResult structure.
 * Rejects malformed scores, missing ai_summary, or missing metric breakdowns.
 */
export function validateFinalEvaluation(raw: unknown): ValidationResult<FinalEvaluationPayload> {
  if (typeof raw !== "object" || raw === null) {
    return { success: false, errors: ["Response must be a non-null object"] };
  }

  const obj = raw as Record<string, unknown>;
  const errors: string[] = [];

  const overallScore = validateScore(obj.overall_score);
  if (overallScore === null) {
    errors.push("Field 'overall_score' must be an integer between 0 and 100");
  }

  const aiSummary = typeof obj.ai_summary === "string" ? obj.ai_summary.trim() : "";
  if (!aiSummary || aiSummary.length < 10) {
    errors.push("Field 'ai_summary' must be a non-empty string of at least 10 characters");
  }

  if (typeof obj.general_performance !== "object" || obj.general_performance === null) {
    errors.push("Missing required 'general_performance' object");
  }

  const rawPerf = (obj.general_performance as Record<string, unknown>) || {};
  const requiredPerfKeys = [
    "answerCorrectness",
    "communication",
    "clarity",
    "deliveryConfidence",
    "problemSolving",
    "technicalDepth",
  ] as const;

  const generalPerformance: Partial<FinalEvaluationGeneralPerformance> = {};
  for (const k of requiredPerfKeys) {
    const s = validateScore(rawPerf[k]);
    if (s === null) {
      errors.push(`Performance score '${k}' must be an integer between 0 and 100`);
    } else {
      generalPerformance[k] = s;
    }
  }

  const roleMetrics: Array<{ name: string; score: number }> = [];
  if (Array.isArray(obj.role_specific_metrics)) {
    for (let idx = 0; idx < obj.role_specific_metrics.length; idx++) {
      const m = obj.role_specific_metrics[idx];
      if (typeof m === "object" && m !== null) {
        const item = m as Record<string, unknown>;
        const name = typeof item.name === "string" ? item.name.trim() : "";
        const score = validateScore(item.score);
        if (!name) {
          errors.push(`role_specific_metrics[${idx}]: missing required 'name'`);
        }
        if (score === null) {
          errors.push(`role_specific_metrics[${idx}]: score must be an integer between 0 and 100`);
        }
        if (name && score !== null) {
          roleMetrics.push({ name, score });
        }
      } else {
        errors.push(`role_specific_metrics[${idx}]: must be a non-null object`);
      }
    }
  } else {
    errors.push("Missing required 'role_specific_metrics' array");
  }

  const parseDomainList = (arr: unknown): FinalEvaluationDomainItem[] => {
    const res: FinalEvaluationDomainItem[] = [];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === "object" && item !== null) {
          const d = item as Record<string, unknown>;
          const domain = typeof d.domain === "string" ? d.domain.trim() : "";
          const explanation = typeof d.explanation === "string" ? d.explanation.trim() : "";
          const evidence = typeof d.evidence === "string" ? d.evidence.trim() : "";
          if (domain) {
            res.push({ domain, explanation, evidence });
          }
        }
      }
    }
    return res;
  };

  const parseFocusAreas = (arr: unknown): FinalEvaluationFocusAreaItem[] => {
    const res: FinalEvaluationFocusAreaItem[] = [];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === "object" && item !== null) {
          const f = item as Record<string, unknown>;
          const domain = typeof f.domain === "string" ? f.domain.trim() : "";
          const level = typeof f.level === "string" ? f.level.trim() : "Focus Area";
          const explanation = typeof f.explanation === "string" ? f.explanation.trim() : "";
          const evidence = typeof f.evidence === "string" ? f.evidence.trim() : "";
          if (domain) {
            res.push({ domain, level, explanation, evidence });
          }
        }
      }
    }
    return res;
  };

  const parsePrepFocus = (arr: unknown): FinalEvaluationPreparationFocusItem[] => {
    const res: FinalEvaluationPreparationFocusItem[] = [];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === "object" && item !== null) {
          const p = item as Record<string, unknown>;
          const category = typeof p.category === "string" ? p.category.trim() : "";
          const leadInText = typeof p.leadInText === "string" ? p.leadInText.trim() : "";
          const bulletPoints = sanitizeStringList(p.bulletPoints);
          if (category) {
            res.push({ category, leadInText, bulletPoints });
          }
        }
      }
    }
    return res;
  };

  if (errors.length > 0) {
    return { success: false, errors };
  }

  return {
    success: true,
    data: {
      overall_score: overallScore!,
      ai_summary: aiSummary,
      general_performance: generalPerformance as FinalEvaluationGeneralPerformance,
      role_specific_metrics: roleMetrics,
      strong_domains: parseDomainList(obj.strong_domains),
      focus_areas: parseFocusAreas(obj.focus_areas),
      preparation_focus: parsePrepFocus(obj.preparation_focus),
    },
  };
}

/**
 * Standard JSON schema representations for Gemini responseSchema enforcement.
 */
export const GEMINI_SCHEMAS = {
  questionGeneration: {
    type: "OBJECT",
    properties: {
      questions: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            question: { type: "STRING" },
            category: { type: "STRING", enum: ["technical", "system_design", "behavioral"] },
            difficulty: { type: "STRING", enum: ["easy", "medium", "hard"] },
            intent: { type: "STRING" },
            expected_topics: { type: "ARRAY", items: { type: "STRING" } },
            time_limit_seconds: { type: "INTEGER" },
          },
          required: ["question", "category", "difficulty", "time_limit_seconds"],
        },
      },
    },
    required: ["questions"],
  },
  turnEvaluation: {
    type: "OBJECT",
    properties: {
      evaluation: {
        type: "OBJECT",
        properties: {
          score: { type: "INTEGER" },
          status: { type: "STRING" },
          category_scores: {
            type: "OBJECT",
            properties: {
              answer_correctness: { type: "INTEGER" },
              technical_depth: { type: "INTEGER" },
              problem_solving: { type: "INTEGER" },
              communication: { type: "INTEGER" },
              delivery_confidence: { type: "INTEGER" },
              clarity: { type: "INTEGER" },
            },
            required: [
              "answer_correctness",
              "technical_depth",
              "problem_solving",
              "communication",
              "delivery_confidence",
              "clarity",
            ],
          },
          strengths: { type: "ARRAY", items: { type: "STRING" } },
          improvements: { type: "ARRAY", items: { type: "STRING" } },
          short_feedback: { type: "STRING" },
          evaluator_feedback: { type: "STRING" },
          knowledge_gaps: { type: "ARRAY", items: { type: "STRING" } },
        },
        required: [
          "score",
          "status",
          "category_scores",
          "strengths",
          "improvements",
          "short_feedback",
          "evaluator_feedback",
          "knowledge_gaps",
        ],
      },
      decision: {
        type: "OBJECT",
        properties: {
          recommended_next_action: {
            type: "STRING",
            enum: ["FOLLOW_UP", "NEXT_QUESTION", "CHANGE_TOPIC", "END_INTERVIEW"],
          },
          recommended_focus: { type: "STRING" },
          transition_acknowledgement: { type: "STRING" },
        },
        required: ["recommended_next_action"],
      },
      next_question: {
        type: "OBJECT",
        properties: {
          question: { type: "STRING" },
          category: { type: "STRING", enum: ["technical", "system_design", "behavioral"] },
          difficulty: { type: "STRING", enum: ["easy", "medium", "hard"] },
          intent: { type: "STRING" },
          expected_topics: { type: "ARRAY", items: { type: "STRING" } },
          time_limit_seconds: { type: "INTEGER" },
        },
        required: ["question", "category", "difficulty", "time_limit_seconds"],
      },
    },
    required: ["evaluation", "decision"],
  },
  finalEvaluation: {
    type: "OBJECT",
    properties: {
      overall_score: { type: "INTEGER" },
      ai_summary: { type: "STRING" },
      general_performance: {
        type: "OBJECT",
        properties: {
          answerCorrectness: { type: "INTEGER" },
          communication: { type: "INTEGER" },
          clarity: { type: "INTEGER" },
          deliveryConfidence: { type: "INTEGER" },
          problemSolving: { type: "INTEGER" },
          technicalDepth: { type: "INTEGER" },
        },
        required: [
          "answerCorrectness",
          "communication",
          "clarity",
          "deliveryConfidence",
          "problemSolving",
          "technicalDepth",
        ],
      },
      role_specific_metrics: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            name: { type: "STRING" },
            score: { type: "INTEGER" },
          },
          required: ["name", "score"],
        },
      },
      strong_domains: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            domain: { type: "STRING" },
            explanation: { type: "STRING" },
            evidence: { type: "STRING" },
          },
          required: ["domain", "explanation", "evidence"],
        },
      },
      focus_areas: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            domain: { type: "STRING" },
            level: { type: "STRING" },
            explanation: { type: "STRING" },
            evidence: { type: "STRING" },
          },
          required: ["domain", "level", "explanation", "evidence"],
        },
      },
      preparation_focus: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            category: { type: "STRING" },
            leadInText: { type: "STRING" },
            bulletPoints: { type: "ARRAY", items: { type: "STRING" } },
          },
          required: ["category", "leadInText", "bulletPoints"],
        },
      },
    },
    required: [
      "overall_score",
      "ai_summary",
      "general_performance",
      "role_specific_metrics",
      "strong_domains",
      "focus_areas",
      "preparation_focus",
    ],
  },
};
