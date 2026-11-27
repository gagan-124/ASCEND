/**
 * Authoritative prompt builder and input sanitizer for ASCEND interview question generation.
 * Decoupled as a pure, dependency-free module to enable 100% deterministic unit testing
 * in Node.js while executing natively in Deno Edge Runtime.
 */

export type ExperienceLevel = 'entry' | 'junior' | 'mid' | 'senior' | 'lead';
export type DbExperienceLevel = 'student' | 'entry' | 'junior' | 'mid' | 'senior';
export type Difficulty = 'easy' | 'medium' | 'hard';
export type InterviewMode = 'role' | 'resume';
export type FocusArea = 'comprehensive' | 'technical' | 'behavioral' | 'system_design';

export interface ResumeContext {
  summary?: string;
  skills: string[];
  experience: Array<{
    title: string;
    company: string;
    duration?: string;
    highlights?: string[];
  }>;
  projects: Array<{
    name: string;
    technologies?: string[];
    description?: string;
  }>;
}

export interface CandidateIntelligenceContext {
  candidateName?: string;
  currentRecentRole?: string;
  totalExperience?: string;
  coreSkills: string[];
  strongAreas: string[];
}

export interface ValidatedInterviewInput {
  role: string;
  roleDescription: string | null;
  field: string;
  targetExperienceLevel: ExperienceLevel;
  dbExperienceLevel: DbExperienceLevel;
  difficulty: Difficulty;
  mode: InterviewMode;
  focusArea: FocusArea;
  skills: string[];
  jobDescription: string | null;
  resumeContext: ResumeContext | null;
  candidateIntelligence: CandidateIntelligenceContext | null;
  previousQuestions: string[];
  questionCount: number;
}

/**
 * Validates, normalizes, and sanitizes untrusted client configuration fields.
 */
export function validateAndSanitizeGenerationInput(
  body: Record<string, unknown>
): ValidatedInterviewInput {
  // 1. Role validation & sanitization
  const rawRole = typeof body.role === 'string' ? body.role.trim() : '';
  const sanitizedRole = rawRole.replace(/[\x00-\x1F\x7F<>]/g, '').trim();
  const role = sanitizedRole.length > 0 ? sanitizedRole.slice(0, 100) : 'Software Engineer';

  // Role description (optional detailed context)
  const rawRoleDesc =
    typeof body.roleDescription === 'string'
      ? body.roleDescription
      : typeof body.selectedRoleDescription === 'string'
      ? body.selectedRoleDescription
      : '';
  const roleDescription =
    rawRoleDesc.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, 300) || null;

  // 2. Field / Category
  const rawField =
    typeof body.selectedField === 'string'
      ? body.selectedField
      : typeof body.field === 'string'
      ? body.field
      : '';
  const field = rawField.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, 60);

  // 3. Experience level and Difficulty normalization:
  // Maps user-facing selection ('Entry', 'Mid', 'Senior', 'Lead', etc.)
  // and maintains dbExperienceLevel for PostgreSQL check constraint:
  // CHECK (experience_level IN ('student', 'entry', 'junior', 'mid', 'senior'))
  const rawDiff = typeof body.difficulty === 'string' ? body.difficulty.toLowerCase().trim() : '';
  const rawExpInput =
    typeof body.rawExperienceLevel === 'string'
      ? body.rawExperienceLevel
      : typeof body.experienceLevel === 'string'
      ? body.experienceLevel
      : '';
  const expLower = rawExpInput.toLowerCase().trim();

  let targetExperienceLevel: ExperienceLevel = 'mid';
  if (
    expLower === 'lead' ||
    expLower === 'staff' ||
    expLower === 'principal' ||
    expLower === 'director' ||
    rawDiff === 'lead'
  ) {
    targetExperienceLevel = 'lead';
  } else if (expLower === 'senior' || expLower === 'sr' || rawDiff === 'senior') {
    targetExperienceLevel = 'senior';
  } else if (
    expLower === 'entry' ||
    expLower === 'intern' ||
    expLower === 'student' ||
    rawDiff === 'entry'
  ) {
    targetExperienceLevel = 'entry';
  } else if (expLower === 'junior' || expLower === 'jr' || rawDiff === 'junior') {
    targetExperienceLevel = 'junior';
  } else {
    targetExperienceLevel = 'mid';
  }

  // Database column compatibility (maps 'lead' to 'senior' for DB check constraint)
  const dbExperienceLevel: DbExperienceLevel =
    targetExperienceLevel === 'lead' ? 'senior' : targetExperienceLevel;

  // Difficulty tier: 'easy' | 'medium' | 'hard'
  let difficulty: Difficulty = 'medium';
  if (rawDiff === 'easy' || rawDiff === 'medium' || rawDiff === 'hard') {
    difficulty = rawDiff;
  } else if (targetExperienceLevel === 'entry' || targetExperienceLevel === 'junior') {
    difficulty = 'easy';
  } else if (targetExperienceLevel === 'lead' || targetExperienceLevel === 'senior') {
    difficulty = 'hard';
  } else {
    difficulty = 'medium';
  }

  // 5. Screening mode normalization: 'role' | 'resume'
  const rawMode = typeof body.mode === 'string' ? body.mode.toLowerCase().trim() : '';
  const rawType = typeof body.interviewType === 'string' ? body.interviewType.toLowerCase().trim() : '';
  const mode: InterviewMode = rawMode === 'resume' || rawType === 'resume' ? 'resume' : 'role';

  // 6. Focus area / evaluation mode normalization:
  // 'comprehensive' | 'technical' | 'behavioral' | 'system_design'
  const rawFocus =
    typeof body.focusArea === 'string'
      ? body.focusArea.toLowerCase().trim()
      : typeof body.focus === 'string'
      ? body.focus.toLowerCase().trim()
      : typeof body.interviewMode === 'string'
      ? body.interviewMode.toLowerCase().trim()
      : rawMode !== 'role' && rawMode !== 'resume'
      ? rawMode
      : rawType !== 'role' && rawType !== 'resume'
      ? rawType
      : 'comprehensive';

  let focusArea: FocusArea = 'comprehensive';
  if (rawFocus === 'technical' || rawFocus === 'tech') {
    focusArea = 'technical';
  } else if (rawFocus === 'behavioral' || rawFocus === 'behavioural') {
    focusArea = 'behavioral';
  } else if (
    rawFocus === 'system_design' ||
    rawFocus === 'system design' ||
    rawFocus === 'system-design' ||
    rawFocus === 'sys_design' ||
    rawFocus === 'architecture'
  ) {
    focusArea = 'system_design';
  } else if (rawFocus === 'comprehensive' || rawFocus === 'mixed') {
    focusArea = 'comprehensive';
  } else {
    focusArea = 'comprehensive';
  }

  // 7. Skills & focus topics extraction & sanitization
  let skills: string[] = [];
  const rawSkillsList: unknown[] = [];
  if (Array.isArray(body.skills)) {
    rawSkillsList.push(...body.skills);
  }
  if (Array.isArray(body.focusTopics)) {
    rawSkillsList.push(...body.focusTopics);
  }
  if (Array.isArray(body.topics)) {
    rawSkillsList.push(...body.topics);
  }
  if (rawSkillsList.length > 0) {
    const rawSkills = rawSkillsList
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((s) => s.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, 50));
    skills = Array.from(new Set(rawSkills)).slice(0, 20);
  }

  // 8. Job description sanitization
  let jobDescription: string | null = null;
  if (typeof body.jobDescription === 'string') {
    const trimmedJd = body.jobDescription.replace(/[\x00-\x08\x0B-\x1F\x7F]/g, '').trim();
    if (trimmedJd.length > 0) {
      jobDescription = trimmedJd.slice(0, 4000);
    }
  }

  // 9. Parsed resume context extraction
  let resumeContext: ResumeContext | null = null;
  const rawResume =
    typeof body.parsedResume === 'object' && body.parsedResume !== null
      ? (body.parsedResume as Record<string, unknown>)
      : null;

  if (rawResume) {
    const summary =
      typeof rawResume.summary === 'string'
        ? rawResume.summary.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, 1000)
        : undefined;

    const resumeSkills: string[] = [];
    if (Array.isArray(rawResume.skills)) {
      for (const item of rawResume.skills) {
        if (typeof item === 'string') {
          resumeSkills.push(item.trim().slice(0, 50));
        } else if (typeof item === 'object' && item !== null && 'items' in item && Array.isArray((item as { items: unknown[] }).items)) {
          for (const subItem of (item as { items: unknown[] }).items) {
            if (typeof subItem === 'string') {
              resumeSkills.push(subItem.trim().slice(0, 50));
            }
          }
        }
      }
    }

    const experience: ResumeContext['experience'] = [];
    if (Array.isArray(rawResume.experience)) {
      for (const exp of rawResume.experience.slice(0, 4)) {
        if (typeof exp === 'object' && exp !== null) {
          const e = exp as Record<string, unknown>;
          const title = typeof e.title === 'string' ? e.title.trim().slice(0, 80) : '';
          const company = typeof e.company === 'string' ? e.company.trim().slice(0, 80) : '';
          const duration = typeof e.duration === 'string' ? e.duration.trim().slice(0, 50) : undefined;
          let highlights: string[] = [];
          if (Array.isArray(e.highlights)) {
            highlights = e.highlights
              .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
              .map((h) => h.trim().slice(0, 200))
              .slice(0, 3);
          } else if (typeof e.description === 'string' && e.description.trim().length > 0) {
            highlights = [e.description.trim().slice(0, 200)];
          }

          if (title || company) {
            experience.push({ title, company, duration, highlights });
          }
        }
      }
    }

    const projects: ResumeContext['projects'] = [];
    if (Array.isArray(rawResume.projects)) {
      for (const proj of rawResume.projects.slice(0, 4)) {
        if (typeof proj === 'object' && proj !== null) {
          const p = proj as Record<string, unknown>;
          const name = typeof p.name === 'string' ? p.name.trim().slice(0, 80) : '';
          const desc = typeof p.description === 'string' ? p.description.trim().slice(0, 250) : undefined;
          let technologies: string[] = [];
          if (Array.isArray(p.technologies)) {
            technologies = p.technologies
              .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
              .map((t) => t.trim().slice(0, 40))
              .slice(0, 8);
          }
          if (name) {
            projects.push({ name, technologies, description: desc });
          }
        }
      }
    }

    resumeContext = {
      summary,
      skills: Array.from(new Set(resumeSkills)).slice(0, 20),
      experience,
      projects,
    };
  }

  // 10. Candidate intelligence extraction
  let candidateIntelligence: CandidateIntelligenceContext | null = null;
  const rawIntel =
    typeof body.candidateIntelligence === 'object' && body.candidateIntelligence !== null
      ? (body.candidateIntelligence as Record<string, unknown>)
      : null;

  if (rawIntel) {
    const keyInfo =
      typeof rawIntel.keyInfo === 'object' && rawIntel.keyInfo !== null
        ? (rawIntel.keyInfo as Record<string, unknown>)
        : {};

    const candidateName =
      typeof keyInfo.candidateName === 'string'
        ? keyInfo.candidateName.trim().slice(0, 60)
        : undefined;
    const currentRecentRole =
      typeof keyInfo.currentRecentRole === 'string'
        ? keyInfo.currentRecentRole.trim().slice(0, 80)
        : undefined;
    const totalExperience =
      typeof keyInfo.totalExperience === 'string'
        ? keyInfo.totalExperience.trim().slice(0, 40)
        : undefined;

    let coreSkills: string[] = [];
    if (Array.isArray(keyInfo.coreSkills)) {
      coreSkills = keyInfo.coreSkills
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().slice(0, 40))
        .slice(0, 15);
    }

    let strongAreas: string[] = [];
    if (Array.isArray(rawIntel.strongAreas)) {
      strongAreas = rawIntel.strongAreas
        .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
        .map((a) => a.trim().slice(0, 50))
        .slice(0, 5);
    }

    candidateIntelligence = {
      candidateName,
      currentRecentRole,
      totalExperience,
      coreSkills,
      strongAreas,
    };
  }

  // 11. Previous questions for anti-repetition
  let previousQuestions: string[] = [];
  if (Array.isArray(body.previousQuestions)) {
    previousQuestions = body.previousQuestions
      .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
      .map((q) => q.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, 300))
      .slice(0, 15);
  }

  // 12. Question count: bounded between 1 and 10
  const questionCount =
    typeof body.questionCount === 'number' && !Number.isNaN(body.questionCount)
      ? Math.max(1, Math.min(10, Math.floor(body.questionCount)))
      : 3;

  return {
    role,
    roleDescription,
    field,
    targetExperienceLevel,
    dbExperienceLevel,
    difficulty,
    mode,
    focusArea,
    skills,
    jobDescription,
    resumeContext,
    candidateIntelligence,
    previousQuestions,
    questionCount,
  };
}

/**
 * Builds the comprehensive, contextual Gemini prompt guaranteeing that all configuration parameters
 * (role, mode, focusArea, seniority, difficulty, skills, resume, JD, past questions) meaningfully shape the generated questions.
 */
export function buildInterviewGenerationPrompt(input: ValidatedInterviewInput): string {
  const {
    role,
    roleDescription,
    field,
    targetExperienceLevel,
    difficulty,
    mode,
    focusArea,
    skills,
    jobDescription,
    resumeContext,
    candidateIntelligence,
    previousQuestions,
    questionCount,
  } = input;

  // 1. Focus Area & Mode Directives
  let modeDirective = '';
  if (focusArea === 'technical') {
    modeDirective = `ASSESSMENT FOCUS: TECHNICAL DEEP-DIVE
- Focus exclusively on technical competence, engineering mechanics, implementation knowledge, algorithms, language/framework internals, debugging, and performance optimization.
- Question 1 (category: "technical"): Core language/framework fundamentals, mechanics, and memory/execution model.
- Question 2 (category: "technical"): Practical implementation problem, edge cases, error handling, or live debugging scenario.
- Question 3 (category: "system_design"): System optimization, concurrency, throughput, caching, or low-level technical trade-offs.
Do not ask generic behavioral questions in this technical deep-dive.`;
  } else if (focusArea === 'behavioral') {
    modeDirective = `ASSESSMENT FOCUS: BEHAVIORAL & LEADERSHIP COMPETENCIES
- Focus exclusively on behavioral, interpersonal, communication, ownership, and team leadership competencies using the STAR method (Situation, Task, Action, Result).
- Question 1 (category: "behavioral"): Technical collaboration, cross-functional communication, or resolving technical disagreements.
- Question 2 (category: "behavioral"): Project ownership, dealing with ambiguous requirements, deadline pressure, or prioritizing tech debt vs. feature delivery.
- Question 3 (category: "behavioral"): Navigating production failure or mistake, post-incident accountability, mentoring, or influencing team engineering culture.
Do not ask pure coding syntax or whiteboard algorithm questions in this behavioral screening.`;
  } else if (focusArea === 'system_design') {
    modeDirective = `ASSESSMENT FOCUS: SYSTEM DESIGN & DISTRIBUTED ARCHITECTURE
- Focus exclusively on large-scale system design, component boundaries, scalability, reliability, data modeling, and architectural trade-offs.
- Question 1 (category: "system_design"): High-level component architecture, API contracts, and data flow for a critical service in the ${role} domain.
- Question 2 (category: "system_design"): Scalability, data partitioning/sharding, caching topologies, read/write throughput, and bottleneck resolution.
- Question 3 (category: "system_design"): Resilience, fault tolerance, consistency models, failure isolation, and disaster recovery.
Do not ask isolated syntax or basic behavioral questions in this system design assessment.`;
  } else {
    // Comprehensive / Mixed
    modeDirective = `ASSESSMENT FOCUS: COMPREHENSIVE / BALANCED EVALUATION
- Deliver a deliberate, multifaceted evaluation across technical depth, system architecture, and professional ownership:
- Question 1 (category: "technical"): Core technical fundamentals, framework/domain mechanics, or implementation depth.
- Question 2 (category: "system_design"): Applied architectural problem, component interaction, scalability, or engineering trade-offs.
- Question 3 (category: "behavioral"): Professional ownership, team collaboration, technical decision-making under constraints, or engineering leadership.`;
  }

  // 2. Seniority Depth Rubric
  let seniorityDirective = '';
  switch (targetExperienceLevel) {
    case 'entry':
    case 'junior':
      seniorityDirective = `SENIORITY CALIBRATION: JUNIOR / ENTRY LEVEL
- Core Focus: Fundamentals, basic implementation, common concepts, and guided problem-solving.
- Scope & Depth: Assess foundational engineering principles, core syntax, common APIs, basic data structures, and how standard concepts work under the hood.
- Scenario Style: Provide well-scoped, clearly bounded problems with defined inputs. Evaluate how the candidate reasons through standard edge cases and whether they understand the fundamental 'why' behind the tools they use.
- Expectations: Focus on core understanding and guided reasoning. Do not expect enterprise distributed architecture, multi-team governance, or organizational strategy.`;
      break;
    case 'mid':
      seniorityDirective = `SENIORITY CALIBRATION: MID-LEVEL
- Core Focus: Practical implementation, debugging, design decisions, and real-world scenarios.
- Scope & Depth: Assess practical production implementation, real-world constraints, end-to-end feature delivery, debugging realistic production errors, and clean API design.
- Scenario Style: Present realistic engineering situations requiring practical trade-offs (e.g., caching vs. data freshness, readability vs. micro-optimizations, error handling in external API calls).
- Expectations: Expect autonomous execution, production reliability awareness, and sound technical decision-making.`;
      break;
    case 'senior':
      seniorityDirective = `SENIORITY CALIBRATION: SENIOR LEVEL
- Core Focus: Complex technical trade-offs, scalability, architecture, production challenges, and system-level reasoning.
- Scope & Depth: Assess complex technical trade-offs (e.g., strong consistency vs. eventual consistency, latency vs. throughput, CAP theorem balances), resilience, concurrency, scalability, and long-term maintainability.
- Scenario Style: Present multi-service scenarios with conflicting constraints, failure modes, and production war stories. Challenge the candidate on non-functional requirements (security, observability, zero-downtime migrations).
- Expectations: Expect deep system-level reasoning, battle-tested architectural instincts, and ownership of cross-service impacts.`;
      break;
    case 'lead':
      seniorityDirective = `SENIORITY CALIBRATION: LEAD / PRINCIPAL LEVEL
- Core Focus: Technical strategy, architecture ownership, mentoring, engineering leadership, and cross-team decision-making.
- Scope & Depth: Assess technical strategy, architecture ownership, evolutionary system design, engineering governance, and managing technical debt.
- Scenario Style: Present ambiguous organizational and system dilemmas: balancing architectural purity with business delivery deadlines, driving consensus across engineering teams, mentoring senior engineers, and aligning technical roadmaps with business objectives.
- Expectations: Expect strategic leadership, cross-team technical leadership, engineering culture elevation, and high-level architectural stewardship.`;
      break;
  }

  // 3. Difficulty Tier Rubric
  let difficultyDirective = '';
  switch (difficulty) {
    case 'easy':
      difficultyDirective = `DIFFICULTY TIER: EASY (Foundational)
- Questions should present straightforward, standard scenarios with established industry patterns. Avoid convoluted edge cases or catastrophic multi-system failure modes.`;
      break;
    case 'medium':
      difficultyDirective = `DIFFICULTY TIER: MEDIUM (Standard Production)
- Questions should present realistic production scenarios with subtle constraints or competing priorities requiring balanced trade-offs.`;
      break;
    case 'hard':
      difficultyDirective = `DIFFICULTY TIER: HARD (Expert / Complex)
- Questions should present high-stakes, edge-case distributed failures, large-scale concurrency bottlenecks, complex legacy migrations, or high-ambiguity organizational dilemmas.`;
      break;
  }

  // 4. Contextual Grounding Sections
  const contextSections: string[] = [];

  if (roleDescription) {
    contextSections.push(`ROLE SPECIALIZATION CONTEXT:
${roleDescription.trim()}`);
  }

  if (skills.length > 0) {
    contextSections.push(`TARGET SKILLS & FOCUS TOPICS:
The interview must specifically probe some of these key skills and topics: ${skills.join(', ')}.`);
  }

  if (mode === 'resume' || resumeContext || candidateIntelligence) {
    const resumeLines: string[] = ['VERIFIED CANDIDATE RESUME & EXPERIENCE CONTEXT:'];
    if (candidateIntelligence?.currentRecentRole || candidateIntelligence?.totalExperience) {
      resumeLines.push(
        `- Background: ${candidateIntelligence.currentRecentRole || 'Professional'} (${candidateIntelligence.totalExperience || 'Experienced'})`
      );
    }
    if (candidateIntelligence?.strongAreas && candidateIntelligence.strongAreas.length > 0) {
      resumeLines.push(`- Core Strengths: ${candidateIntelligence.strongAreas.join(', ')}`);
    }
    if (resumeContext?.summary) {
      resumeLines.push(`- Summary: ${resumeContext.summary}`);
    }
    if (resumeContext?.experience && resumeContext.experience.length > 0) {
      resumeLines.push('- Key Past Roles:');
      for (const exp of resumeContext.experience) {
        const highlightsStr = exp.highlights && exp.highlights.length > 0 ? ` (${exp.highlights.join('; ')})` : '';
        resumeLines.push(`  * ${exp.title} at ${exp.company}${exp.duration ? ` [${exp.duration}]` : ''}${highlightsStr}`);
      }
    }
    if (resumeContext?.projects && resumeContext.projects.length > 0) {
      resumeLines.push('- Noteworthy Projects:');
      for (const proj of resumeContext.projects) {
        const techStr = proj.technologies && proj.technologies.length > 0 ? ` [Tech: ${proj.technologies.join(', ')}]` : '';
        resumeLines.push(`  * ${proj.name}${techStr}: ${proj.description || ''}`);
      }
    }
    resumeLines.push(
      `\nRESUME GROUNDING DIRECTIVE:\nYou MUST anchor questions directly to the candidate's actual projects, past roles, and listed accomplishments (e.g., 'On your resume at [Company], you worked on [Project/Tech]—how did you approach...?'). Probe specific architectural choices and contributions mentioned in their background.`
    );
    contextSections.push(resumeLines.join('\n'));
  }

  if (jobDescription) {
    contextSections.push(`TARGET JOB DESCRIPTION CONTEXT:
${jobDescription.trim()}

JOB DESCRIPTION GROUNDING DIRECTIVE:
Directly tailor the questions to evaluate whether the candidate has the exact capabilities, competencies, and technical background required by this job description.`);
  }

  if (previousQuestions.length > 0) {
    contextSections.push(`ANTI-REPETITION CONSTRAINTS (DO NOT REPEAT):
The candidate has already been asked the following questions in recent sessions or the current session. You MUST NOT repeat, rephrase, or ask close variations of any of these:
${previousQuestions.map((q, idx) => `${idx + 1}. "${q}"`).join('\n')}
Ensure every generated question targets a NEW scenario and distinct competency.`);
  }

  const prompt = `You are Ira, an expert, personable technical interviewer at ASCEND with a natural, conversational demeanor.
Generate ${questionCount} realistic, professional interview questions for a candidate interviewing for the role of: "${role}"${field ? ` (${field})` : ''}.
Target seniority level: "${targetExperienceLevel.toUpperCase()}".
Target difficulty: "${difficulty.toUpperCase()}".
Interview mode: "${mode === 'resume' ? 'Resume-Based Project & Experience Screening' : 'Domain & Competency Assessment'}".
Focus area: "${focusArea.toUpperCase()}".

${modeDirective}

${seniorityDirective}

${difficultyDirective}

${contextSections.join('\n\n')}

Core Conversational & Assessment Delivery Guidelines:
- Conversational Delivery: Formulate questions in natural, spoken English as if speaking live with a colleague. Use natural contractions ("let's", "you'd", "we'll", "don't", "that's") rather than stiff, robotic textbook phrasing.
- Pacing & Natural Pauses: Use punctuation (commas, em-dashes —, and occasional ellipses ...) to create natural cadence, rhythm, and conversational breathing room when synthesized into speech (e.g., "Alright, let's explore your approach—what trade-offs did you consider?" or "Hmm... take a moment on this one: how would you handle...").
- Strict Vocal Cleanliness: NEVER include bracketed stage directions, fake vocalizations, or sound effect annotations such as [coughs], [clears throat], *sigh*, <pause>, or [chuckles]. The text-to-speech engine reads text literally. Rely exclusively on phrasing and punctuation for delivery.
- Contextual Wit & Respect: You may occasionally incorporate mild, context-appropriate technical wit or lighthearted remarks when framing a complex scenario (e.g., "We've all seen production alert storms at 3 AM..."), but always remain respectful, encouraging, and professional. Never mock, belittle, or undermine the candidate.
- Focus & Brevity: Each question must be 1 to 3 spoken sentences maximum, sharply addressing one primary technical or behavioral objective. Do not bundle multiple sprawling sub-questions together. Avoid unnecessary filler words.
- Assessment Integrity: Never alter the meaning, target difficulty, or scoring requirements of an assessment question to make it sound conversational. Maintain high technical rigor and clarity.
- Diversity & Originality: Avoid generic, high-level textbook questions (e.g., "What is polymorphism?", "Explain the event loop in theory", or "Tell me about a time you had a conflict"). Ground each question in a concrete, situational challenge relevant to the role and competencies.
- Distinct Competencies: Each question in this interview MUST assess a completely different technical or behavioral competency. Never ask two questions probing the same sub-topic or technology.
- Realistic Workplace Scenarios: Frame questions within realistic production challenges, trade-off decisions, architectural dilemmas, or collaboration incidents rather than theoretical trivia.
- Avoid Near-Duplicates: Ensure no two questions are paraphrases or near-duplicate variations of each other.

Output Schema:
- Output ONLY valid JSON matching this schema:
{
  "questions": [
    {
      "question": "question text",
      "category": "technical",
      "difficulty": "${difficulty}",
      "time_limit_seconds": 180
    }
  ]
}`;

  return prompt;
}

/**
 * Evaluates whether two question strings are duplicates or near-duplicates
 * using normalized stemmed token set Jaccard similarity.
 */
export function isNearDuplicateQuestion(q1: string, q2: string, threshold = 0.6): boolean {
  const getTokens = (str: string): Set<string> => {
    const stopWords = new Set(['what', 'how', 'when', 'where', 'which', 'would', 'could', 'should', 'your', 'with', 'about', 'time', 'describe', 'explain']);
    const rawTokens = str
      .toLowerCase()
      .replace(/[^a-z0-9]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 3 && !stopWords.has(w));

    return new Set(
      rawTokens.map((w) =>
        w.endsWith('ing') ? w.slice(0, -3) : w.endsWith('es') ? w.slice(0, -2) : w.endsWith('s') ? w.slice(0, -1) : w
      )
    );
  };

  const t1 = getTokens(q1);
  const t2 = getTokens(q2);
  if (t1.size === 0 || t2.size === 0) return false;

  let intersection = 0;
  for (const t of t1) {
    if (t2.has(t)) intersection += 1;
  }
  const union = new Set([...t1, ...t2]).size;
  return union > 0 && intersection / union >= threshold;
}
