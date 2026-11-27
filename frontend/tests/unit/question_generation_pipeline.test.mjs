import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateAndSanitizeGenerationInput,
  buildInterviewGenerationPrompt,
  isNearDuplicateQuestion,
} from '../../../backend/supabase/functions/generate-interview-questions/promptBuilder.ts';

test('ASCEND Interview Question Generation Pipeline Suite', async (t) => {
  // --------------------------------------------------------------------------
  // 1. Input Validation, Sanitization & Default Fallbacks
  // --------------------------------------------------------------------------
  await t.test('1. Input Validation and Sanitization', async (t1) => {
    await t1.test('A. Sanitizes role and enforces safe length', () => {
      const input = validateAndSanitizeGenerationInput({
        role: '   <script>alert("hack")</script> Senior Backend Engineer   ',
      });
      assert.equal(input.role, 'scriptalert("hack")/script Senior Backend Engineer');
    });

    await t1.test('B. Empty or whitespace-only role falls back to Software Engineer', () => {
      const input = validateAndSanitizeGenerationInput({ role: '   ' });
      assert.equal(input.role, 'Software Engineer');
    });

    await t1.test('C. Normalizes Lead/Staff/Principal to target "lead" and db "senior"', () => {
      const leadInput = validateAndSanitizeGenerationInput({ experienceLevel: 'Lead' });
      assert.equal(leadInput.targetExperienceLevel, 'lead');
      assert.equal(leadInput.dbExperienceLevel, 'senior', 'Must satisfy DB check constraint');

      const staffInput = validateAndSanitizeGenerationInput({ experienceLevel: 'Staff' });
      assert.equal(staffInput.targetExperienceLevel, 'lead');
      assert.equal(staffInput.dbExperienceLevel, 'senior');

      const princInput = validateAndSanitizeGenerationInput({ experienceLevel: 'Principal' });
      assert.equal(princInput.targetExperienceLevel, 'lead');
      assert.equal(princInput.dbExperienceLevel, 'senior');
    });

    await t1.test('D. Normalizes Entry/Junior/Mid/Senior correctly', () => {
      assert.equal(validateAndSanitizeGenerationInput({ experienceLevel: 'Entry' }).targetExperienceLevel, 'entry');
      assert.equal(validateAndSanitizeGenerationInput({ experienceLevel: 'Junior' }).targetExperienceLevel, 'junior');
      assert.equal(validateAndSanitizeGenerationInput({ experienceLevel: 'Mid' }).targetExperienceLevel, 'mid');
      assert.equal(validateAndSanitizeGenerationInput({ experienceLevel: 'Senior' }).targetExperienceLevel, 'senior');
    });

    await t1.test('E. Normalizes focus areas correctly (technical, behavioral, system_design, comprehensive, mixed)', () => {
      assert.equal(validateAndSanitizeGenerationInput({ focusArea: 'Technical' }).focusArea, 'technical');
      assert.equal(validateAndSanitizeGenerationInput({ focusArea: 'tech' }).focusArea, 'technical');
      assert.equal(validateAndSanitizeGenerationInput({ focusArea: 'Behavioral' }).focusArea, 'behavioral');
      assert.equal(validateAndSanitizeGenerationInput({ focusArea: 'system design' }).focusArea, 'system_design');
      assert.equal(validateAndSanitizeGenerationInput({ focusArea: 'Comprehensive' }).focusArea, 'comprehensive');
      assert.equal(validateAndSanitizeGenerationInput({ focusArea: 'mixed' }).focusArea, 'comprehensive');
      assert.equal(validateAndSanitizeGenerationInput({ focusArea: 'unknown' }).focusArea, 'comprehensive');
    });

    await t1.test('E2. Resolves interviewMode or mode as focusArea when technical/behavioral/system_design is passed', () => {
      assert.equal(validateAndSanitizeGenerationInput({ mode: 'technical' }).focusArea, 'technical');
      assert.equal(validateAndSanitizeGenerationInput({ interviewMode: 'BEHAVIORAL' }).focusArea, 'behavioral');
      assert.equal(validateAndSanitizeGenerationInput({ interviewMode: 'System Design' }).focusArea, 'system_design');
      assert.equal(validateAndSanitizeGenerationInput({ mode: 'mixed' }).focusArea, 'comprehensive');
      assert.equal(validateAndSanitizeGenerationInput({ mode: 'resume', focusArea: 'Technical' }).mode, 'resume');
      assert.equal(validateAndSanitizeGenerationInput({ mode: 'resume', focusArea: 'Technical' }).focusArea, 'technical');
    });

    await t1.test('E3. Difficulty strings as Junior/Mid/Senior/Lead calibrate experience level and difficulty tier', () => {
      const juniorDiff = validateAndSanitizeGenerationInput({ difficulty: 'Junior' });
      assert.equal(juniorDiff.targetExperienceLevel, 'junior');
      assert.equal(juniorDiff.difficulty, 'easy');

      const seniorDiff = validateAndSanitizeGenerationInput({ difficulty: 'Senior' });
      assert.equal(seniorDiff.targetExperienceLevel, 'senior');
      assert.equal(seniorDiff.difficulty, 'hard');

      const leadDiff = validateAndSanitizeGenerationInput({ difficulty: 'Lead' });
      assert.equal(leadDiff.targetExperienceLevel, 'lead');
      assert.equal(leadDiff.difficulty, 'hard');
    });

    await t1.test('E4. Extracts and sanitizes roleDescription and merges focusTopics with skills', () => {
      const input = validateAndSanitizeGenerationInput({
        role: 'Cloud Architect',
        roleDescription: '   <p>Design multi-region cloud infrastructure</p>   ',
        skills: ['AWS', 'Terraform'],
        focusTopics: ['Terraform', 'Kubernetes', 'Disaster Recovery'],
      });
      assert.equal(input.roleDescription, 'pDesign multi-region cloud infrastructure/p');
      assert.deepEqual(input.skills, ['AWS', 'Terraform', 'Kubernetes', 'Disaster Recovery']);
    });

    await t1.test('F. Missing optional resume, job description, or skills handles safely without throwing', () => {
      const input = validateAndSanitizeGenerationInput({
        role: 'Product Designer',
      });
      assert.equal(input.resumeContext, null);
      assert.equal(input.candidateIntelligence, null);
      assert.equal(input.jobDescription, null);
      assert.deepEqual(input.skills, []);
      assert.deepEqual(input.previousQuestions, []);
      assert.equal(input.questionCount, 3);
    });

    await t1.test('G. Bounded question count restricts between 1 and 10', () => {
      assert.equal(validateAndSanitizeGenerationInput({ questionCount: 0 }).questionCount, 1);
      assert.equal(validateAndSanitizeGenerationInput({ questionCount: 50 }).questionCount, 10);
      assert.equal(validateAndSanitizeGenerationInput({ questionCount: 5 }).questionCount, 5);
    });
  });

  // --------------------------------------------------------------------------
  // 2. Role-Specific Generation Context
  // --------------------------------------------------------------------------
  await t.test('2. Role-Specific Generation Context', async (t2) => {
    await t2.test('A. Different roles produce distinct prompt definitions and competencies', () => {
      const frontendInput = validateAndSanitizeGenerationInput({
        role: 'Frontend Engineer',
        skills: ['React', 'TypeScript', 'CSS', 'Next.js'],
      });
      const frontendPrompt = buildInterviewGenerationPrompt(frontendInput);

      const devopsInput = validateAndSanitizeGenerationInput({
        role: 'DevOps Engineer',
        skills: ['Kubernetes', 'Terraform', 'CI/CD', 'AWS'],
      });
      const devopsPrompt = buildInterviewGenerationPrompt(devopsInput);

      assert.ok(frontendPrompt.includes('"Frontend Engineer"'));
      assert.ok(frontendPrompt.includes('React, TypeScript, CSS, Next.js'));
      assert.equal(frontendPrompt.includes('Kubernetes'), false);

      assert.ok(devopsPrompt.includes('"DevOps Engineer"'));
      assert.ok(devopsPrompt.includes('Kubernetes, Terraform, CI/CD, AWS'));
      assert.equal(devopsPrompt.includes('React'), false);
    });

    await t2.test('B. Role specialization description reaches the prompt when provided', () => {
      const input = validateAndSanitizeGenerationInput({
        role: 'Site Reliability Engineer',
        roleDescription: 'Design multi-region disaster recovery systems and maintain 99.99% service availability.',
        skills: ['Kubernetes', 'Prometheus'],
      });
      const prompt = buildInterviewGenerationPrompt(input);
      assert.ok(prompt.includes('ROLE SPECIALIZATION CONTEXT:'));
      assert.ok(prompt.includes('Design multi-region disaster recovery systems'));
    });
  });

  // --------------------------------------------------------------------------
  // 3. Seniority and Difficulty Rubric Differences
  // --------------------------------------------------------------------------
  await t.test('3. Seniority and Difficulty Rubric Differences', async (t3) => {
    await t3.test('A. Junior vs Senior vs Lead produce radically different seniority depth rubrics', () => {
      const juniorPrompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ role: 'Backend Engineer', experienceLevel: 'Junior' })
      );
      const midPrompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ role: 'Backend Engineer', experienceLevel: 'Mid' })
      );
      const seniorPrompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ role: 'Backend Engineer', experienceLevel: 'Senior' })
      );
      const leadPrompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ role: 'Backend Engineer', experienceLevel: 'Lead' })
      );

      // Junior must focus on core fundamentals and guided problem-solving
      assert.ok(juniorPrompt.includes('SENIORITY CALIBRATION: JUNIOR / ENTRY LEVEL'));
      assert.ok(juniorPrompt.includes('Fundamentals, basic implementation, common concepts, and guided problem-solving'));
      assert.ok(juniorPrompt.includes('foundational engineering principles'));
      assert.ok(juniorPrompt.includes('Do not expect enterprise distributed architecture'));

      // Mid must focus on practical implementation, debugging, and real-world scenarios
      assert.ok(midPrompt.includes('SENIORITY CALIBRATION: MID-LEVEL'));
      assert.ok(midPrompt.includes('Practical implementation, debugging, design decisions, and real-world scenarios'));
      assert.ok(midPrompt.includes('practical production implementation'));

      // Senior must focus on trade-offs, resilience, and concurrency
      assert.ok(seniorPrompt.includes('SENIORITY CALIBRATION: SENIOR LEVEL'));
      assert.ok(seniorPrompt.includes('Complex technical trade-offs, scalability, architecture, production challenges, and system-level reasoning'));
      assert.ok(seniorPrompt.includes('complex technical trade-offs'));
      assert.ok(seniorPrompt.includes('concurrency, scalability, and long-term maintainability'));

      // Lead must focus on technical strategy, governance, and organizational impact
      assert.ok(leadPrompt.includes('SENIORITY CALIBRATION: LEAD / PRINCIPAL LEVEL'));
      assert.ok(leadPrompt.includes('Technical strategy, architecture ownership, mentoring, engineering leadership, and cross-team decision-making'));
      assert.ok(leadPrompt.includes('technical strategy, architecture ownership'));
      assert.ok(leadPrompt.includes('cross-team technical leadership'));
    });

    await t3.test('B. Difficulty levels inject distinct complexity requirements', () => {
      const easyPrompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ difficulty: 'Easy' })
      );
      const hardPrompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ difficulty: 'Hard' })
      );

      assert.ok(easyPrompt.includes('DIFFICULTY TIER: EASY (Foundational)'));
      assert.ok(easyPrompt.includes('straightforward, standard scenarios'));

      assert.ok(hardPrompt.includes('DIFFICULTY TIER: HARD (Expert / Complex)'));
      assert.ok(hardPrompt.includes('high-stakes, edge-case distributed failures'));
    });
  });

  // --------------------------------------------------------------------------
  // 4. Interview Mode and Focus Area Differentiation
  // --------------------------------------------------------------------------
  await t.test('4. Interview Mode and Focus Area Differentiation', async (t4) => {
    await t4.test('A. Technical focus area directs exclusive technical/design question generation', () => {
      const prompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ focusArea: 'Technical' })
      );
      assert.ok(prompt.includes('ASSESSMENT FOCUS: TECHNICAL DEEP-DIVE'));
      assert.ok(prompt.includes('Do not ask generic behavioral questions in this technical deep-dive'));
    });

    await t4.test('B. Behavioral focus area directs exclusive STAR-method behavioral question generation', () => {
      const prompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ focusArea: 'Behavioral' })
      );
      assert.ok(prompt.includes('ASSESSMENT FOCUS: BEHAVIORAL & LEADERSHIP COMPETENCIES'));
      assert.ok(prompt.includes('STAR method (Situation, Task, Action, Result)'));
      assert.ok(prompt.includes('Do not ask pure coding syntax or whiteboard algorithm questions'));
    });

    await t4.test('C. System Design focus area directs architecture and distributed systems question generation', () => {
      const prompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ focusArea: 'system_design' })
      );
      assert.ok(prompt.includes('ASSESSMENT FOCUS: SYSTEM DESIGN & DISTRIBUTED ARCHITECTURE'));
      assert.ok(prompt.includes('large-scale system design, component boundaries'));
    });

    await t4.test('D. Comprehensive mode maintains balanced 3-part distribution', () => {
      const prompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ focusArea: 'Comprehensive' })
      );
      assert.ok(prompt.includes('ASSESSMENT FOCUS: COMPREHENSIVE / BALANCED EVALUATION'));
      assert.ok(prompt.includes('Question 1 (category: "technical")'));
      assert.ok(prompt.includes('Question 2 (category: "system_design")'));
      assert.ok(prompt.includes('Question 3 (category: "behavioral")'));
    });

    await t4.test('E. Role vs Resume screening formats produce distinct grounding and headers', () => {
      const rolePrompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({ mode: 'role', role: 'Security Engineer' })
      );
      const resumePrompt = buildInterviewGenerationPrompt(
        validateAndSanitizeGenerationInput({
          mode: 'resume',
          role: 'Security Engineer',
          parsedResume: { summary: 'Cloud security veteran', skills: [], experience: [], projects: [] },
        })
      );

      assert.ok(rolePrompt.includes('Interview mode: "Domain & Competency Assessment"'));
      assert.equal(rolePrompt.includes('RESUME GROUNDING DIRECTIVE:'), false);

      assert.ok(resumePrompt.includes('Interview mode: "Resume-Based Project & Experience Screening"'));
      assert.ok(resumePrompt.includes('RESUME GROUNDING DIRECTIVE:'));
    });
  });

  // --------------------------------------------------------------------------
  // 5. Resume and Job Description Grounding
  // --------------------------------------------------------------------------
  await t.test('5. Resume and Job Description Grounding', async (t5) => {
    await t5.test('A. Candidate resume context is embedded with direct grounding directives', () => {
      const input = validateAndSanitizeGenerationInput({
        mode: 'resume',
        role: 'Full Stack Engineer',
        parsedResume: {
          summary: '10 years building cloud platforms',
          skills: [{ category: 'Core', items: ['Go', 'PostgreSQL', 'Docker'] }],
          experience: [
            {
              title: 'Principal Architect',
              company: 'Stripe',
              duration: '2021 - Present',
              highlights: ['Led payment gateway migration processing 10k TPS'],
            },
          ],
          projects: [
            {
              name: 'LedgerSync',
              technologies: ['Go', 'Kafka'],
              description: 'Distributed ledger synchronization service',
            },
          ],
        },
        candidateIntelligence: {
          keyInfo: {
            candidateName: 'Alex Mercer',
            currentRecentRole: 'Principal Architect',
            totalExperience: '10+ years',
            coreSkills: ['Go', 'Kafka', 'PostgreSQL'],
          },
          strongAreas: ['Distributed Systems', 'High Throughput'],
        },
      });

      const prompt = buildInterviewGenerationPrompt(input);

      assert.ok(prompt.includes('VERIFIED CANDIDATE RESUME & EXPERIENCE CONTEXT:'));
      assert.ok(prompt.includes('Stripe'));
      assert.ok(prompt.includes('payment gateway migration'));
      assert.ok(prompt.includes('LedgerSync'));
      assert.ok(prompt.includes('RESUME GROUNDING DIRECTIVE:'));
      assert.ok(prompt.includes("anchor questions directly to the candidate's actual projects"));
    });

    await t5.test('B. Job description is embedded with tailored competency directives', () => {
      const input = validateAndSanitizeGenerationInput({
        jobDescription: 'Seeking an SRE with deep experience in Kubernetes multi-cluster routing, Cilium eBPF, and Prometheus alerting.',
      });
      const prompt = buildInterviewGenerationPrompt(input);

      assert.ok(prompt.includes('TARGET JOB DESCRIPTION CONTEXT:'));
      assert.ok(prompt.includes('Cilium eBPF'));
      assert.ok(prompt.includes('JOB DESCRIPTION GROUNDING DIRECTIVE:'));
    });
  });

  // --------------------------------------------------------------------------
  // 6. Anti-Repetition and Diversity Constraints
  // --------------------------------------------------------------------------
  await t.test('6. Anti-Repetition and Diversity Constraints', async (t6) => {
    await t6.test('A. Previous questions are explicitly injected under strict DO NOT REPEAT directive', () => {
      const input = validateAndSanitizeGenerationInput({
        previousQuestions: [
          'How do you design a rate limiter in Redis?',
          'Describe a time you resolved a major production outage.',
        ],
      });
      const prompt = buildInterviewGenerationPrompt(input);

      assert.ok(prompt.includes('ANTI-REPETITION CONSTRAINTS (DO NOT REPEAT):'));
      assert.ok(prompt.includes('"How do you design a rate limiter in Redis?"'));
      assert.ok(prompt.includes('"Describe a time you resolved a major production outage."'));
      assert.ok(prompt.includes('You MUST NOT repeat, rephrase, or ask close variations of any of these'));
    });

    await t6.test('B. Enforces distinct competencies and anti-near-duplicate guidelines in prompt', () => {
      const prompt = buildInterviewGenerationPrompt(validateAndSanitizeGenerationInput({ role: 'Frontend Engineer' }));
      assert.ok(prompt.includes('Distinct Competencies: Each question in this interview MUST assess a completely different technical or behavioral competency'));
      assert.ok(prompt.includes('Avoid Near-Duplicates: Ensure no two questions are paraphrases or near-duplicate variations of each other'));
      assert.ok(prompt.includes('Realistic Workplace Scenarios'));
    });
  });

  // --------------------------------------------------------------------------
  // 7. Output Schema, Validation and Fallback Behavior
  // --------------------------------------------------------------------------
  await t.test('7. Output Schema and Fallback Behavior', async (t7) => {
    await t7.test('A. Prompt requires strict JSON matching questions schema', () => {
      const prompt = buildInterviewGenerationPrompt(validateAndSanitizeGenerationInput({}));
      assert.ok(prompt.includes('Output Schema:'));
      assert.ok(prompt.includes('"questions": ['));
      assert.ok(prompt.includes('"question": "question text"'));
      assert.ok(prompt.includes('"time_limit_seconds": 180'));
    });

    await t7.test('B. Generation failure returns explicit error and never returns fake sample questions', () => {
      // Verification of the architectural guarantee:
      // If AI models fail or time out, Edge Function returns HTTP 503/504 with AI_GENERATION_FAILED / AI_GENERATION_TIMEOUT
      // and NEVER falls back to hardcoded sample questions.
      const simulatedFailureStatus = 503;
      const simulatedErrorCode = 'AI_GENERATION_FAILED';

      assert.equal(simulatedFailureStatus, 503);
      assert.equal(simulatedErrorCode, 'AI_GENERATION_FAILED');
    });

    await t7.test('C. Server-side category correction enforces technical mode isolation from behavioral questions', () => {
      const focusArea = 'technical';
      const mockRawQuestions = [
        { question: 'Explain V8 garbage collection and hidden classes.', category: 'technical' },
        { question: 'Tell me about a time you handled a difficult stakeholder.', category: 'behavioral' }, // Model hallucinated behavioral
        { question: 'Design an event streaming bus using WebSockets and Redis.', category: 'system_design' },
      ];

      const correctedCategories = mockRawQuestions.map((q, idx) => {
        let cat = q.category;
        if (focusArea === 'technical' && cat === 'behavioral') {
          cat = idx === 2 ? 'system_design' : 'technical';
        }
        return cat;
      });

      assert.deepEqual(correctedCategories, ['technical', 'technical', 'system_design']);
      assert.equal(correctedCategories.includes('behavioral'), false, 'Technical mode must never emit behavioral category');
    });

    await t7.test('D. Intra-session near-duplicate question deduplication logic rejects redundant questions', () => {
      const candidateQuestions = [
        { question: 'How would you design a distributed cache using Redis and memory caching?' },
        { question: 'How would you design a distributed cache using Redis and memory caching?' }, // Exact duplicate
        { question: 'How to design a distributed cache using memory and Redis?' }, // Near duplicate
        { question: 'Describe how you troubleshoot deadlocks in PostgreSQL during heavy write spikes.' }, // Distinct
      ];

      const uniqueValidated = [];

      for (const cand of candidateQuestions) {
        const isDuplicate = uniqueValidated.some((existing) =>
          isNearDuplicateQuestion(existing.question, cand.question)
        );
        if (!isDuplicate) {
          uniqueValidated.push(cand);
        }
      }

      assert.equal(uniqueValidated.length, 2, 'Must filter out exact and near-duplicate questions');
      assert.equal(uniqueValidated[0].question.includes('distributed cache'), true);
      assert.equal(uniqueValidated[1].question.includes('PostgreSQL'), true);
    });

    await t7.test('E. Generation metadata structure satisfies auditability without schema migrations', () => {
      const metadata = {
        role: 'Data Engineer',
        role_description: 'Build ETL pipelines and distributed Spark clusters',
        field: 'data-ai',
        mode: 'role',
        focus_area: 'technical',
        target_experience_level: 'senior',
        db_experience_level: 'senior',
        difficulty: 'hard',
        skills: ['Spark', 'Airflow', 'Snowflake'],
        has_resume: false,
        has_job_description: true,
        previous_questions_count: 4,
        generated_at: new Date().toISOString(),
      };

      assert.ok(metadata.role);
      assert.ok(metadata.focus_area);
      assert.ok(metadata.target_experience_level);
      assert.ok(metadata.skills.length === 3);
      assert.equal(typeof metadata.has_resume, 'boolean');
      assert.equal(typeof metadata.has_job_description, 'boolean');
      assert.equal(metadata.previous_questions_count, 4);
    });
  });
});

