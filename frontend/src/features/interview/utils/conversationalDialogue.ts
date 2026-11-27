import type { Question } from '@/types/question';

/**
 * Normalizes technical terminology, abbreviations, and symbols so speech synthesis
 * engines pronounce them conversationally rather than reading raw characters.
 */
export function normalizeTextForSpeech(text: string): string {
  if (!text) return '';
  return text
    // Strip markdown formatting
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/#{1,6}\s+/g, '')
    .replace(/`([^`]+)`/g, '$1')
    // Strip bracketed or asterisks stage directions and vocal annotations (e.g. [coughs], *sigh*, <pause>)
    .replace(/\[\s*(?:coughs?|clears?\s+throat|throat\s+clearing|sighs?|pause|laughter|giggles?|chuckles?)\s*\]/gi, '')
    .replace(/\*\s*(?:coughs?|clears?\s+throat|sighs?|giggles?|chuckles?)\s*\*/gi, '')
    .replace(/<\/?(?:cough|pause|sigh|throat)\b[^>]*>/gi, '')
    // Technical pronunciation replacements (plurals before singulars)
    .replace(/\bPostgreSQL\b/gi, 'Postgres Q L')
    .replace(/\bNoSQL\b/gi, 'No-Sequel')
    .replace(/\bSQL\b/gi, 'Sequel')
    .replace(/\bAPIs\b/g, 'A-P-Is')
    .replace(/\bAPI\b/g, 'A-P-I')
    .replace(/\bRESTful\b/gi, 'Rest-ful')
    .replace(/\bREST\b/g, 'Rest')
    .replace(/\bGraphQL\b/gi, 'Graph Q L')
    .replace(/\bAWS\b/g, 'A-W-S')
    .replace(/\bGCP\b/g, 'G-C-P')
    .replace(/\bCI\/CD\b/gi, 'C-I C-D')
    .replace(/\bUI\/UX\b/gi, 'U-I U-X')
    .replace(/\bHTML\b/gi, 'H-T-M-L')
    .replace(/\bCSS\b/gi, 'C-S-S')
    .replace(/\bSDKs\b/g, 'S-D-Ks')
    .replace(/\bSDK\b/g, 'S-D-K')
    .replace(/\bJSON\b/gi, 'Jason')
    .replace(/\bJWT\b/gi, 'J-W-T')
    .replace(/\bOAuth\b/gi, 'O-Auth')
    .replace(/\bKubernetes\b/gi, 'Kube-net-ees')
    .replace(/\bK8s\b/gi, 'K-eights')
    .replace(/\bKafka\b/gi, 'Kaff-ka')
    .replace(/\bRedis\b/gi, 'Red-iss')
    .replace(/\bi\.e\./gi, 'that is')
    .replace(/\be\.g\./gi, 'for example')
    // Preserve natural punctuation while cleaning whitespace
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,?!;:])/g, '$1')
    .trim();
}

/**
 * Selects the highest quality natural/neural conversational English voice available in the browser.
 * Explicitly avoids legacy, robotic SAPI5 Desktop voices (e.g. "Microsoft David Desktop").
 */
export function selectBestConversationalVoice(
  voices: SpeechSynthesisVoice[]
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;

  const enVoices = voices.filter((v) => v.lang.startsWith('en'));
  if (enVoices.length === 0) return voices[0] || null;

  // Tier 1: Modern Neural / Online conversational voices (Edge & Chrome)
  const topTier =
    enVoices.find((v) => {
      const name = v.name.toLowerCase();
      const isNatural =
        name.includes('natural') || name.includes('online') || name.includes('neural');
      const isPreferred =
        name.includes('aria') ||
        name.includes('jenny') ||
        name.includes('guy') ||
        name.includes('ava');
      return isNatural && isPreferred;
    }) ||
    enVoices.find((v) => {
      const name = v.name.toLowerCase();
      return (
        (name.includes('natural') || name.includes('online') || name.includes('neural')) &&
        !name.includes('desktop')
      );
    });

  if (topTier) return topTier;

  // Tier 2: High-quality Google and Apple platform voices
  const platformTier = enVoices.find((v) => {
    const name = v.name.toLowerCase();
    return (
      name.includes('google') ||
      name.includes('samantha') ||
      name.includes('karen') ||
      name.includes('victoria') ||
      name.includes('zoe')
    );
  });

  if (platformTier) return platformTier;

  // Tier 3: Any modern English voice that is NOT an old robotic desktop synth
  const nonDesktopVoice = enVoices.find((v) => {
    const name = v.name.toLowerCase();
    return (
      !name.includes('desktop') && (v.lang === 'en-US' || v.lang === 'en-GB')
    );
  });

  if (nonDesktopVoice) return nonDesktopVoice;

  // Fallback
  return enVoices.find((v) => v.lang === 'en-US' || v.lang === 'en-GB') || enVoices[0];
}

export interface ConversationalDialogueParams {
  questionIndex: number;
  totalQuestions: number;
  question: Question;
  roleTitle?: string;
  previousAnswer?: string | null;
}

export interface ConversationalDialogueResult {
  spokenText: string;
  transcriptText: string;
}

const NATURAL_TRANSITION_BRIDGES = [
  "That makes sense. Let's look at",
  "Got it. Thanks for walking through that. Now, let's explore",
  "Understood. Let's turn to",
  "Thanks for explaining your approach. Building on that foundation, let's look at",
  "All right, that's a solid breakdown. Let's examine",
];

/**
 * Builds conversational dialogue for IRA that greets the candidate naturally on Question 1
 * and provides contextual acknowledgements and bridges for subsequent questions.
 */
export function buildConversationalQuestionDialogue(
  params: ConversationalDialogueParams
): ConversationalDialogueResult {
  const { questionIndex, totalQuestions, question, roleTitle, previousAnswer } = params;
  const categoryLabel = (question.category || 'technical').replace(/_/g, ' ');
  const normalizedQuestionText = normalizeTextForSpeech(question.text);

  // Question 1: Natural warm greeting and introduction to the role
  if (questionIndex === 0) {
    const cleanRole = (roleTitle || 'software engineering').trim();
    const spokenText = `Hello, welcome to your interview. I'm Ira, your AI interviewer today for the ${cleanRole} position. Let's begin with our first question on ${categoryLabel}: ${normalizedQuestionText}`;
    const transcriptText = `Question 1 (${question.category.toUpperCase()}): ${question.text}`;

    return { spokenText, transcriptText };
  }

  // Subsequent questions: Conversational acknowledgement and bridge
  const hasSubstantialAnswer =
    Boolean(previousAnswer) && (previousAnswer?.trim().split(/\s+/).length || 0) > 10;

  // Select bridge deterministically to avoid repeating the exact same phrase
  const bridgeIndex = (questionIndex - 1) % NATURAL_TRANSITION_BRIDGES.length;
  const bridgePrefix = hasSubstantialAnswer
    ? NATURAL_TRANSITION_BRIDGES[bridgeIndex]
    : "Got it. Let's move on to our next question on";

  const isFinalQuestion = questionIndex === totalQuestions - 1;

  let spokenText = '';
  if (isFinalQuestion) {
    spokenText = `Thanks for that. For our final question on ${categoryLabel}: ${normalizedQuestionText}`;
  } else {
    spokenText = `${bridgePrefix} ${categoryLabel}: ${normalizedQuestionText}`;
  }

  const transcriptText = `Question ${questionIndex + 1} (${question.category.toUpperCase()}): ${question.text}`;

  return { spokenText, transcriptText };
}

export interface InterviewIntroductionParams {
  roleTitle?: string;
  difficulty?: string;
  mode?: string;
  questionCount?: number;
}

/**
 * Generates IRA's conversational introduction welcoming the candidate before any technical questions.
 */
export function buildInterviewIntroduction(
  params: InterviewIntroductionParams = {}
): ConversationalDialogueResult {
  const cleanRole = (params.roleTitle || 'Software Engineer').trim();
  const cleanDiff = (params.difficulty || 'Medium').trim();
  const count = params.questionCount || 3;
  const modeLabel = params.mode === 'resume' ? 'resume and technical screening' : 'interview';

  const spokenText = `Hey, welcome! I'm Ira, and I'll be conducting your ${modeLabel} today for the ${cleanRole} position at ${cleanDiff} difficulty. We'll work through ${count} questions. I'll listen to your answers, and we can explore your reasoning with follow-up questions where it makes sense. If you need me to repeat something, explain a question, pause, or move on, just tell me. You can also type your response whenever you prefer. Ready to get started?`;

  const transcriptText = `Hey, welcome! I'm Ira, and I'll be conducting your ${modeLabel} today for the position of ${cleanRole} (${cleanDiff} difficulty). We'll work through ${count} questions. I'll listen to your answers, and we can explore your reasoning with follow-up questions where it makes sense. If you need me to repeat something, explain a question, pause, or move on, just tell me. You can also type your response whenever you prefer. Ready to get started?`;

  return { spokenText, transcriptText };
}

export interface IntroWelcomeParams {
  roleTitle?: string;
  difficulty?: string;
  mode?: string;
}

/**
 * Turn 1: Warm introduction welcoming the candidate and inviting them to introduce themselves.
 */
export function buildIntroWelcomeDialogue(
  params: IntroWelcomeParams = {}
): ConversationalDialogueResult {
  const cleanRole = (params.roleTitle || 'Software Engineer').trim();
  const cleanDiff = (params.difficulty || 'Medium').trim();
  const modeLabel =
    params.mode === 'behavioral'
      ? 'behavioral leadership interview'
      : params.mode === 'resume'
      ? 'resume and experience review'
      : 'technical interview';

  const spokenText = `Hey, welcome! I'm Ira, and I'll be conducting your ${modeLabel} today for the ${cleanRole} role. Before we dive into the questions, I'd love to learn a little about you. Could you briefly introduce yourself and share what you've been working on recently?`;

  const transcriptText = `Hey, welcome! I'm Ira, and I'll be conducting your ${modeLabel} today for the ${cleanRole} position (${cleanDiff} difficulty). Before we dive into the questions, I'd love to learn a little about you. Could you briefly introduce yourself and share what you've been working on recently?`;

  return { spokenText, transcriptText };
}

export interface IntroBackgroundParams {
  candidateIntro?: string;
  roleTitle?: string;
  mode?: string;
}

/**
 * Turn 3: Acknowledges candidate's background and asks a relevant conversational follow-up based on mode.
 */
export function buildIntroBackgroundDialogue(
  params: IntroBackgroundParams = {}
): ConversationalDialogueResult {
  const mode = (params.mode || 'technical').toLowerCase();
  const cleanRole = (params.roleTitle || 'Software Engineer').trim();

  let spokenText = '';
  let transcriptText = '';

  if (mode === 'behavioral') {
    spokenText = `Thanks for sharing that! That gives me great context. In your recent work as a ${cleanRole}, what kind of team dynamics, collaboration, or ownership opportunities have you enjoyed the most?`;
    transcriptText = `Thanks for sharing that! That gives me great context. In your recent work as a ${cleanRole}, what kind of team dynamics, collaboration, or ownership opportunities have you enjoyed the most?`;
  } else if (mode === 'resume') {
    spokenText = `Thanks for that overview! That gives me great context on your background. Looking at your recent projects, what's a standout feature or system you built that best showcases your skills?`;
    transcriptText = `Thanks for that overview! That gives me great context on your background. Looking at your recent projects, what's a standout feature or system you built that best showcases your skills?`;
  } else {
    spokenText = `Thanks for walking through your background! That's really helpful context. Given your experience, what's a core architectural challenge, technology stack, or complex system you've focused on most recently?`;
    transcriptText = `Thanks for walking through your background! That's really helpful context. Given your experience, what's a core architectural challenge, technology stack, or complex system you've focused on most recently?`;
  }

  return { spokenText, transcriptText };
}

export interface IntroReadinessParams {
  roleTitle?: string;
  difficulty?: string;
  questionCount?: number;
}

/**
 * Turn 5: Acknowledges candidate background response and confirms readiness to begin assessment questions.
 */
export function buildIntroReadinessDialogue(
  params: IntroReadinessParams = {}
): ConversationalDialogueResult {
  const cleanRole = (params.roleTitle || 'Software Engineer').trim();
  const cleanDiff = (params.difficulty || 'Medium').trim();
  const count = params.questionCount || 3;

  const spokenText = `Awesome, thanks for sharing that! We'll work through ${count} questions based on your selected ${cleanRole} role at ${cleanDiff} difficulty. I'll listen to your answers, and we can explore your reasoning with follow-up questions where it makes sense. If you need me to repeat, explain, pause, or move on, just tell me. You can also type your response whenever you prefer. Ready to get started with Question 1?`;

  const transcriptText = `Awesome, thanks for sharing that! We'll work through ${count} questions for the ${cleanRole} role (${cleanDiff} difficulty). I'll listen to your answers, and we can explore your reasoning with follow-up questions where it makes sense. If you need me to repeat, explain, pause, or move on, just tell me. You can also type your response whenever you prefer. Ready to get started with Question 1?`;

  return { spokenText, transcriptText };
}

/**
 * Dialogue for when candidate says "I'm ready" prematurely during introduction
 * before introducing themselves or discussing their background.
 */
export function buildPrematureReadinessDialogue(
  step: 'candidate_intro' | 'background' = 'candidate_intro'
): ConversationalDialogueResult {
  if (step === 'background') {
    const text =
      "We'll start the assessment questions in just a moment! First, I'd love to hear about a key project, technology stack, or challenge you've worked on recently.";
    return { spokenText: text, transcriptText: text };
  }
  const text =
    "We'll start the assessment questions in just a moment! First, I'd love to learn about you. Could you briefly introduce yourself and share what you've been working on?";
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue for explicit intentional skip introduction action.
 */
export function buildSkipIntroDialogue(): ConversationalDialogueResult {
  const text = "Understood! Skipping the introduction. Let's jump straight into Question 1.";
  return { spokenText: text, transcriptText: text };
}

/**
 * Turn 6: Natural transition into Question 1.
 */
export function buildTransitionToFirstQuestionDialogue(): ConversationalDialogueResult {
  const text = "Great! Let's jump right into Question 1.";
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue for when candidate gives an unclear answer during the introduction readiness check.
 */
export function buildReadinessClarificationDialogue(): ConversationalDialogueResult {
  const text = "Whenever you're ready to get started, just say 'I'm ready' or click the ready button below.";
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue for when candidate explicitly asks to wait or is not ready yet.
 */
export function buildReadinessDeclineDialogue(): ConversationalDialogueResult {
  const text = "No rush at all. Take your time, and just say 'I'm ready' whenever you'd like to begin, or you can return to setup.";
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue for repeating the active question.
 */
export function buildRepeatDialogue(questionText: string): ConversationalDialogueResult {
  const normalized = normalizeTextForSpeech(questionText);
  const spokenText = `Sure, let me repeat the question: ${normalized}`;
  const transcriptText = `[Repeated]: ${questionText}`;
  return { spokenText, transcriptText };
}

/**
 * Dialogue for clarifying or explaining the question without revealing expected answers.
 */
export function buildClarificationDialogue(
  questionText: string,
  category?: string
): ConversationalDialogueResult {
  const normalized = normalizeTextForSpeech(questionText);
  const cat = category ? ` regarding ${category.replace(/_/g, ' ')}` : '';
  const spokenText = `To clarify what I'm looking for${cat}: focus on your real-world thought process, architecture, and trade-offs. Here is the question again: ${normalized}`;
  const transcriptText = `[Clarification]: Focus on your thought process, architecture, and trade-offs. Question: ${questionText}`;
  return { spokenText, transcriptText };
}

/**
 * Dialogue when pausing the interview.
 */
export function buildPauseDialogue(): ConversationalDialogueResult {
  const text = "Interview paused. Take your time, and just say 'resume' or click the resume button when you're ready to continue.";
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue when resuming the interview.
 */
export function buildResumeDialogue(questionText?: string): ConversationalDialogueResult {
  if (questionText) {
    const normalized = normalizeTextForSpeech(questionText);
    const spokenText = `Welcome back! Resuming the interview. Here is our question: ${normalized}`;
    const transcriptText = `[Resumed]: ${questionText}`;
    return { spokenText, transcriptText };
  }
  const text = "Welcome back! Resuming the interview.";
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue when skipping a question.
 */
export function buildSkipDialogue(): ConversationalDialogueResult {
  const text = "Got it. We'll skip this question and move on to the next one.";
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue when resetting/correcting an answer.
 */
export function buildCorrectionDialogue(): ConversationalDialogueResult {
  const text = "Sure, go right ahead and restart your answer. I'm listening.";
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue explaining available commands.
 */
export function buildHelpDialogue(): ConversationalDialogueResult {
  const text =
    "You can speak or type throughout the interview. You can ask me to repeat the question, explain or clarify what I mean, pause the interview, resume, skip to the next question, correct your answer, check how many questions are left, or end the session.";
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue stating current progress based on actual session state.
 */
export function buildProgressDialogue(
  currentQuestionIndex: number,
  totalQuestions: number
): ConversationalDialogueResult {
  const current = currentQuestionIndex + 1;
  const remaining = Math.max(0, totalQuestions - current);
  const text = `We are on question ${current} of ${totalQuestions}. You have ${remaining} ${
    remaining === 1 ? 'question' : 'questions'
  } remaining.`;
  return { spokenText: text, transcriptText: text };
}

/**
 * Dialogue concluding the interview session.
 */
export function buildCompletionDialogue(): ConversationalDialogueResult {
  const text =
    "That concludes our interview! Thank you for walking through your approaches with me today. You can now review your comprehensive evaluation results.";
  return { spokenText: text, transcriptText: text };
}
