import React, { useEffect, useMemo, useRef } from 'react';
import {
  SkipForward,
  Volume2,
  ArrowRight,
  Loader2,
  AlertTriangle,
  Bot,
  User,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { TranscriptEntry } from './TranscriptPanel';
import type { InterviewState } from '@/config/interviewConfig';
import { toCanonicalState } from '../utils/interviewStateMachine';

export interface ConversationPanelProps {
  entries: TranscriptEntry[];
  draft: string;
  onDraftChange: (value: string) => void;
  onQuickAction: (text: string) => void;
  onSubmit: () => void;
  onReplay?: () => void;
  onSkip?: () => void;
  currentState: InterviewState;
  submitLabel?: string;
  isSubmitting?: boolean;
  submissionError?: string | null;
  disabled?: boolean;
  isTtsBusy?: boolean;
  className?: string;
}

export const ConversationPanel: React.FC<ConversationPanelProps> = ({
  entries,
  draft,
  onDraftChange,
  onQuickAction,
  onSubmit,
  onReplay,
  onSkip,
  currentState,
  submitLabel = 'Submit Answer',
  isSubmitting = false,
  submissionError = null,
  disabled = false,
  isTtsBusy = false,
  className,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const canonical = toCanonicalState(currentState);

  const quickActions = useMemo(() => {
    if (canonical === 'awaiting_readiness') {
      return ["I'm ready to begin", 'Wait a moment', 'What can I ask you?'];
    }
    if (canonical === 'paused') {
      return ['Resume interview', 'End interview'];
    }
    return [
      'Repeat the question',
      'Can you explain that?',
      'Give me an example',
      'Pause the interview',
      'Skip this question',
      'How many questions left?',
    ];
  }, [canonical]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries]);

  const handleSubmit = () => {
    if (disabled || isSubmitting) return;
    onSubmit();
  };

  return (
    <section
      className={cn(
        'relative w-full h-full rounded-xl bg-[#0a0a0a] border border-[#1f1f1f] flex flex-col overflow-hidden font-sans',
        className
      )}
    >
      {/* Header */}
      <header className="px-4 py-3 border-b border-[#1c1c1c] flex items-center justify-between shrink-0">
        <span className="text-sm font-medium text-white">Conversation</span>
        <span className="flex items-center gap-1.5 text-[11px] font-mono text-white/45">
          <span
            className={cn(
              'w-1.5 h-1.5 rounded-full',
              isTtsBusy ? 'bg-white/70' : 'bg-white/30'
            )}
          />
          {isTtsBusy ? 'Ira speaking' : 'Live'}
        </span>
      </header>

      {/* Transcript */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 p-4 overflow-y-auto space-y-4 scrollbar-thin scrollbar-thumb-white/10"
      >
        {entries.length === 0 ? (
          <div className="h-full flex items-center justify-center text-center text-white/40 text-sm">
            The conversation will appear here as the interview begins.
          </div>
        ) : (
          entries.map((entry) => (
            <div key={entry.id} className="flex items-start gap-3">
              <div
                className={cn(
                  'w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5 border text-white/70',
                  entry.speaker === 'ai'
                    ? 'bg-[#141414] border-[#262626]'
                    : 'bg-white/5 border-white/10'
                )}
              >
                {entry.speaker === 'ai' ? (
                  <Bot className="w-3.5 h-3.5" />
                ) : (
                  <User className="w-3.5 h-3.5" />
                )}
              </div>
              <div className="flex-1 min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-medium text-white/90">
                    {entry.speakerName || (entry.speaker === 'ai' ? 'Interviewer (IRA)' : 'You')}
                  </span>
                  <span className="font-mono text-[10px] text-white/35">{entry.timestamp}</span>
                </div>
                <p className="text-[14px] leading-relaxed text-white/80 whitespace-pre-wrap break-words">
                  {entry.text}
                </p>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Composer */}
      <div className="border-t border-[#1c1c1c] p-3 space-y-2 shrink-0">
        {submissionError && (
          <div className="flex items-center gap-1.5 text-rose-400 text-xs">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Submission failed: {submissionError}</span>
          </div>
        )}

        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="Type your answer, or use your microphone…"
            disabled={disabled}
            className="flex-1 min-h-[52px] max-h-32 p-3 rounded-lg bg-[#050505] border border-[#262626] text-white placeholder-white/35 text-sm focus:outline-none focus:border-white/30 resize-none disabled:opacity-50"
          />
          <button
            type="button"
            onClick={handleSubmit}
            disabled={disabled || isSubmitting}
            className="h-[52px] px-4 rounded-lg bg-white text-black text-sm font-medium hover:bg-white/90 disabled:opacity-40 disabled:hover:bg-white flex items-center gap-2 transition-colors cursor-pointer shrink-0"
          >
            {isSubmitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <span>{submitLabel}</span>
            )}
            {!isSubmitting && <ArrowRight className="w-4 h-4" />}
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {quickActions.map((action, idx) => (
              <button
                key={idx}
                type="button"
                disabled={disabled}
                onClick={() => onQuickAction(action)}
                className="px-2.5 py-1 rounded-md bg-[#141414] hover:bg-[#1c1c1c] border border-[#262626] text-[11px] text-white/65 hover:text-white transition-colors shrink-0 cursor-pointer disabled:opacity-40"
              >
                {action}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onReplay && (
              <button
                type="button"
                onClick={onReplay}
                disabled={isTtsBusy}
                title="Replay question"
                className="h-7 px-2 rounded-md border border-[#262626] text-white/60 hover:text-white hover:bg-[#141414] text-[11px] flex items-center gap-1 disabled:opacity-40 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                Replay
              </button>
            )}
            {onSkip && (
              <button
                type="button"
                onClick={onSkip}
                disabled={disabled || isTtsBusy}
                title="Skip question"
                className="h-7 px-2 rounded-md border border-[#262626] text-white/60 hover:text-white hover:bg-[#141414] text-[11px] flex items-center gap-1 disabled:opacity-40 cursor-pointer"
              >
                <SkipForward className="w-3.5 h-3.5" />
                Skip
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
