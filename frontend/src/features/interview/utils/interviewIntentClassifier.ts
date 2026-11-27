import type { InterviewState } from '@/config/interviewConfig';
import { toCanonicalState } from './interviewStateMachine.ts';

export type IntentAction =
  | 'answer'
  | 'confirm_readiness'
  | 'decline_readiness'
  | 'repeat_question'
  | 'clarify_question'
  | 'pause_interview'
  | 'resume_interview'
  | 'skip_question'
  | 'skip_intro'
  | 'premature_readiness'
  | 'correct_answer'
  | 'help'
  | 'check_progress'
  | 'end_interview'
  | 'unclear_readiness';

export interface ClassifiedIntent {
  action: IntentAction;
  confidence: number;
  reason: string;
  cleanedText: string;
  isCommand: boolean;
}

const TECHNICAL_TERMS = new Set([
  'redis',
  'database',
  'databases',
  'sql',
  'postgres',
  'postgresql',
  'nosql',
  'mongodb',
  'kafka',
  'rabbitmq',
  'cache',
  'caching',
  'writes',
  'reads',
  'migration',
  'migrations',
  'migrating',
  'worker',
  'workers',
  'queue',
  'queues',
  'proxy',
  'reverse proxy',
  'microservice',
  'microservices',
  'api',
  'apis',
  'rest',
  'restful',
  'graphql',
  'docker',
  'kubernetes',
  'k8s',
  'container',
  'containers',
  'architecture',
  'component',
  'components',
  'algorithm',
  'algorithms',
  'latency',
  'throughput',
  'memory',
  'cpu',
  'index',
  'indexing',
  'indexes',
  'table',
  'tables',
  'schema',
  'schemas',
  'transaction',
  'transactions',
  'acid',
  'react',
  'node',
  'nodejs',
  'python',
  'golang',
  'java',
  'rust',
  'server',
  'servers',
  'client',
  'endpoint',
  'endpoints',
  'payload',
  'semaphore',
  'mutex',
  'thread',
  'threads',
  'pipeline',
  'pipelines',
  'deployment',
  'deploying',
  'cluster',
  'sharding',
  'replication',
  'replica',
  'load balancer',
  'state',
  'props',
  'hook',
  'hooks',
  'dom',
  'css',
  'html',
  'json',
  'jwt',
  'token',
  'auth',
  'authentication',
  'authorization',
  'oauth',
  'http',
  'https',
  'websocket',
  'websockets',
  'grpc',
  'configure',
  'configuring',
  'configured',
  'provision',
  'optimize',
  'optimizing',
  'implement',
  'implementing',
]);

function containsTechnicalTerms(text: string): boolean {
  const words = text.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(Boolean);
  return words.some((w) => TECHNICAL_TERMS.has(w));
}

/**
 * Normalizes input text for grammatical and semantic intent inspection.
 */
function normalizeInput(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[.,?!;:"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Authoritative, robust intent classifier.
 * Distinguishes user commands from interview technical answers with state awareness
 * and strict syntax & semantic heuristics.
 */
export function classifyCandidateIntent(
  rawInput: string,
  currentState: InterviewState
): ClassifiedIntent {
  const cleaned = rawInput.trim();
  const normalized = normalizeInput(cleaned);
  const canonicalState = toCanonicalState(currentState);

  if (!cleaned) {
    return {
      action: 'answer',
      confidence: 1.0,
      reason: 'Empty input default',
      cleanedText: '',
      isCommand: false,
    };
  }

  // =========================================================================
  // 0. STATE: introduction (Candidate intro & background discussion)
  // =========================================================================
  if (canonicalState === 'introduction') {
    // 1. Explicit intentional skip introduction commands ONLY
    const explicitSkipPatterns = [
      /^(?:skip|skip\s+intro|skip\s+introduction)$/i,
    ];
    if (explicitSkipPatterns.some((p) => p.test(normalized))) {
      return {
        action: 'skip_intro',
        confidence: 0.98,
        reason: 'Candidate explicitly requested to skip introduction',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    // 2. Readiness statements during introduction must NOT skip the introduction!
    // "I'm ready" or clicking Skip to Q1 must not bypass the introduction.
    const prematureReadinessPatterns = [
      /^(?:(?:i['’]?m|i\s+am)\s+)?ready(?:(?:\s+to\s+(?:start|begin|go))|!)?$/i,
      /^(?:let['’]?s\s+(?:do\s+this|start|begin|go)|start|begin|go\s+ahead)$/i,
      /^(?:ready\s+when\s+you\s+are|ready\s+to\s+get\s+started)$/i,
    ];
    if (prematureReadinessPatterns.some((p) => p.test(normalized))) {
      return {
        action: 'premature_readiness',
        confidence: 0.95,
        reason: 'Candidate stated readiness before introduction completed; introduction must not be bypassed',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    if (/^(?:help|what\s+can\s+i\s+ask|what\s+are\s+the\s+rules)/i.test(normalized)) {
      return {
        action: 'help',
        confidence: 0.95,
        reason: 'Help requested during introduction',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    if (/^(?:exit|quit|cancel|end\s+interview|i\s+want\s+to\s+exit)/i.test(normalized)) {
      return {
        action: 'end_interview',
        confidence: 0.95,
        reason: 'Exit requested during introduction',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    return {
      action: 'answer',
      confidence: 0.95,
      reason: 'Candidate intro or background response',
      cleanedText: cleaned,
      isCommand: false,
    };
  }

  // =========================================================================
  // 1. STATE: awaiting_readiness
  // =========================================================================
  if (canonicalState === 'awaiting_readiness') {
    // Explicit readiness confirmations
    const readinessPatterns = [
      /^(?:(?:yes|yep|yeah|sure|okay|ok)\s*,?\s*)?(?:(?:i['’]?m|i\s+am)\s+)?ready(?:(?:\s+to\s+(?:start|begin|go))|!)?$/i,
      /^(?:yes|yep|yeah|sure|okay|ok)$/i,
      /^(?:(?:yes|yep|yeah|sure|okay|ok)\s*,?\s*)?(?:let['’]?s\s+(?:do\s+this|start|begin|go)|start|begin|go\s+ahead)$/i,
      /^(?:ready\s+when\s+you\s+are|ready\s+to\s+get\s+started)$/i,
    ];

    if (readinessPatterns.some((pattern) => pattern.test(normalized))) {
      return {
        action: 'confirm_readiness',
        confidence: 0.98,
        reason: 'Explicit readiness confirmation phrase',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    // Explicit declines or wait requests
    const declinePatterns = [
      /^(?:not\s+yet|wait|wait\s+a\s+minute|hold\s+on|give\s+me\s+a\s+(?:second|moment|minute)|i['’]?m\s+not\s+ready|no|not\s+ready)$/i,
      /^(?:i\s+need\s+a\s+(?:moment|minute)|can\s+we\s+wait|pause)$/i,
    ];

    if (declinePatterns.some((pattern) => pattern.test(normalized))) {
      return {
        action: 'decline_readiness',
        confidence: 0.95,
        reason: 'Candidate requested to wait or decline readiness',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    // If candidate asked for help or exit in readiness state
    if (/^(?:help|what\s+can\s+i\s+ask|what\s+are\s+the\s+rules)/i.test(normalized)) {
      return {
        action: 'help',
        confidence: 0.95,
        reason: 'Help requested during readiness',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    if (/^(?:exit|quit|cancel|end\s+interview|i\s+want\s+to\s+exit)/i.test(normalized)) {
      return {
        action: 'end_interview',
        confidence: 0.95,
        reason: 'Exit requested during readiness',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    // Unclear response during readiness
    return {
      action: 'unclear_readiness',
      confidence: 0.7,
      reason: 'Unrecognized phrase during awaiting_readiness',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // =========================================================================
  // 2. STATE: paused
  // =========================================================================
  if (canonicalState === 'paused') {
    const resumePatterns = [
      /^(?:resume|resume\s+interview|unpause|continue|let['’]?s\s+continue|i['’]?m\s+back|ready|i['’]?m\s+ready)$/i,
      /^(?:continue\s+interview|let['’]?s\s+resume|start\s+again|go\s+ahead)$/i,
    ];

    if (resumePatterns.some((p) => p.test(normalized))) {
      return {
        action: 'resume_interview',
        confidence: 0.98,
        reason: 'Resume directive while paused',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    if (/^(?:end|exit|quit|cancel|finish)\s*(?:interview)?$/i.test(normalized)) {
      return {
        action: 'end_interview',
        confidence: 0.95,
        reason: 'End interview requested while paused',
        cleanedText: cleaned,
        isCommand: true,
      };
    }

    // Still paused
    return {
      action: 'pause_interview',
      confidence: 0.8,
      reason: 'Input received while paused',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // =========================================================================
  // 3. STATE: Active interview (awaiting_answer / asking_question / follow_up)
  // =========================================================================

  // Guard against misinterpreting technical answers containing words like "next", "pause", "skip", "repeat", "help":
  // Example: "Next, I would configure Redis as a cache."
  // Example: "I want to pause database writes during the migration."
  // Example: "We can skip caching for private routes."
  // Example: "Let me repeat the requirements as I understand them..."
  const hasTechnicalContext = containsTechnicalTerms(cleaned);

  // A. Repeat Question
  // Unambiguous repeat directives:
  const repeatDirectiveRegex =
    /^(?:(?:can|could)\s+you\s+)?(?:please\s+)?(?:repeat|restate|say\s+again|read\s+again)(?:\s+(?:the|that|this))?(?:\s+question)?(?:\s+please)?$/i;
  const whatWasQuestionRegex =
    /^(?:what\s+(?:was|is)\s+(?:the|that)\s+question(?:\s+again)?|repeat\s+please)$/i;

  if (repeatDirectiveRegex.test(normalized) || whatWasQuestionRegex.test(normalized)) {
    return {
      action: 'repeat_question',
      confidence: 0.98,
      reason: 'Unambiguous repeat question command',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // B. Clarify Question / Explain Question
  const clarifyDirectiveRegex =
    /^(?:(?:can|could)\s+you\s+)?(?:please\s+)?(?:explain|clarify|simplify)(?:\s+(?:the|that|this))?(?:\s+question)?(?:\s+(?:what\s+you\s+mean|for\s+me))?(?:\s+please)?$/i;
  const giveExampleRegex =
    /^(?:can\s+you\s+|could\s+you\s+)?(?:give\s+me|provide)\s+(?:an?\s+)?example(?:\s+please)?$/i;
  const whatDoYouMeanRegex =
    /^(?:what\s+do\s+you\s+mean(?:\s+by\s+that)?|i\s+don['’]?t\s+understand\s+(?:the\s+)?question)$/i;

  if (
    clarifyDirectiveRegex.test(normalized) ||
    giveExampleRegex.test(normalized) ||
    whatDoYouMeanRegex.test(normalized)
  ) {
    return {
      action: 'clarify_question',
      confidence: 0.95,
      reason: 'Unambiguous clarification command',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // C. Pause Interview
  // If technical context exists (e.g. "pause database writes"), it's an answer, not a command!
  const isPauseDirective =
    /^(?:(?:can\s+(?:we|you)\s+|please\s+)?pause(?:\s+(?:the\s+)?interview)?(?:\s+for\s+a\s+(?:moment|minute|sec|second))?(?:\s+please)?|take\s+a\s+break|give\s+me\s+a\s+(?:moment|minute|sec|second)|hold\s+on\s+a\s+sec(?:ond)?)$/i.test(
      normalized
    );

  if (isPauseDirective && !hasTechnicalContext) {
    return {
      action: 'pause_interview',
      confidence: 0.95,
      reason: 'Interview pause command without technical context',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // D. Skip Question / Move Forward
  // "Next, I would configure Redis" -> has technical terms ("redis", "configure", "cache") and starts with "Next, I..."
  // Only classify as skip_question if it is a directive to advance, e.g.:
  // "Skip this question", "Next question", "Let's move on", "Skip", "Pass"
  const isSkipDirective =
    /^(?:skip|skip\s+this\s+question|skip\s+question|let['’]?s\s+skip|pass|i['’]?d\s+like\s+to\s+skip|i\s+want\s+to\s+skip|next\s+question|let['’]?s\s+move\s+on(?:\s+to\s+the\s+next\s+question)?|move\s+on)$/i.test(
      normalized
    );

  if (isSkipDirective && !hasTechnicalContext) {
    return {
      action: 'skip_question',
      confidence: 0.95,
      reason: 'Skip question command',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // E. Answer Correction / Reset
  const isCorrectionDirective =
    /^(?:let\s+me\s+correct\s+that|i\s+want\s+to\s+change\s+my\s+answer|scratch\s+that|clear\s+my\s+answer|start\s+over\s+with\s+my\s+answer|let\s+me\s+restart\s+my\s+answer)$/i.test(
      normalized
    );

  if (isCorrectionDirective) {
    return {
      action: 'correct_answer',
      confidence: 0.95,
      reason: 'Answer correction directive',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // F. Progress Check
  const isProgressDirective =
    /^(?:how\s+many\s+questions\s+(?:are\s+)?left|what\s+is\s+my\s+progress|check\s+progress|which\s+question\s+is\s+this|how\s+many\s+questions\s+total)$/i.test(
      normalized
    );

  if (isProgressDirective && !hasTechnicalContext) {
    return {
      action: 'check_progress',
      confidence: 0.95,
      reason: 'Progress check directive',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // G. Help
  const isHelpDirective =
    /^(?:help|what\s+can\s+i\s+ask(?:\s+you)?|what\s+are\s+the\s+commands|what\s+can\s+you\s+do)$/i.test(
      normalized
    );

  if (isHelpDirective && !hasTechnicalContext) {
    return {
      action: 'help',
      confidence: 0.95,
      reason: 'Help command',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // H. End Interview
  const isEndDirective =
    /^(?:end\s+(?:the\s+)?interview|finish\s+(?:the\s+)?interview|quit(?:\s+interview)?|stop\s+(?:the\s+)?interview|i\s+want\s+to\s+(?:end|stop|quit|finish)(?:\s+the\s+interview)?)$/i.test(
      normalized
    );

  if (isEndDirective && !hasTechnicalContext) {
    return {
      action: 'end_interview',
      confidence: 0.95,
      reason: 'End interview command',
      cleanedText: cleaned,
      isCommand: true,
    };
  }

  // Default: Candidate is answering the interview question!
  return {
    action: 'answer',
    confidence: 0.95,
    reason: hasTechnicalContext ? 'Technical vocabulary detected in response' : 'Substantive answer',
    cleanedText: cleaned,
    isCommand: false,
  };
}
