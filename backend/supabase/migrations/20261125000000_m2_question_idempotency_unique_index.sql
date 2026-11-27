-- Migration: 20261125000000_m2_question_idempotency_unique_index.sql
-- Description: Enforces distributed idempotency for interview_questions across concurrent
--              Edge Function isolates by replacing the non-unique (interview_id, question_number)
--              index with a UNIQUE index.
-- Verified against production data prior to creation: 0 duplicate (interview_id, question_number) rows exist.

BEGIN;

DROP INDEX IF EXISTS public.idx_questions_interview_num;

CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_interview_num
  ON public.interview_questions (interview_id, question_number);

COMMIT;
