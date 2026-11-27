import React from 'react';
import { MoreVertical, Mic, Volume2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { HumanFace } from './HumanFace';
import type { InterviewState } from '@/config/interviewConfig';
import { toCanonicalState } from '../utils/interviewStateMachine';

export interface AIInterviewerProps {
  state?: InterviewState;
  audioLevel?: number;
  isSpeaking?: boolean;
  interviewerName?: string;
  className?: string;
}

export const AIInterviewer: React.FC<AIInterviewerProps> = ({
  state = 'READY',
  audioLevel = 0,
  isSpeaking = false,
  interviewerName = 'Interviewer (IRA)',
  className,
}) => {
  const canonical = toCanonicalState(state);
  const isListening =
    state === 'LISTENING' || canonical === 'awaiting_answer' || canonical === 'awaiting_readiness';
  const isThinking =
    state === 'EVALUATING' || canonical === 'processing_answer' || canonical === 'completing';
  const isPaused =
    state === 'PAUSED' || state === 'MEDIA_PAUSED' || canonical === 'paused';
  const speakingActive =
    isSpeaking || canonical === 'introduction' || canonical === 'asking_question' || canonical === 'follow_up';

  const statusLabel = isPaused
    ? 'Paused'
    : speakingActive
    ? canonical === 'introduction'
      ? 'Introducing'
      : 'Speaking'
    : isListening
    ? canonical === 'awaiting_readiness'
      ? 'Waiting for you'
      : 'Listening'
    : isThinking
    ? 'Processing'
    : 'Ready';

  return (
    <div
      className={cn(
        'relative w-full h-full rounded-2xl bg-[#050505] border overflow-hidden flex items-center justify-center select-none transition-colors duration-300',
        speakingActive
          ? 'border-white/25'
          : isListening
          ? 'border-white/20'
          : isPaused
          ? 'border-amber-500/30'
          : 'border-[#1e1e1e]',
        className
      )}
    >
      {/* Top Right Options Menu */}
      <div className="absolute top-3 right-3 z-20">
        <button
          type="button"
          className="w-8 h-8 rounded-lg bg-[#0a0a0a] border border-[#262626] flex items-center justify-center text-white/60 hover:text-white hover:bg-[#141414] transition-colors cursor-pointer"
          title="Interviewer options"
        >
          <MoreVertical className="w-4 h-4" />
        </button>
      </div>

      {/* Central Avatar Visual Presentation */}
      <div className="relative flex items-center justify-center w-48 h-48 sm:w-60 sm:h-60 rounded-full">
        {/* Subtle Outer Frame */}
        <div
          className={cn(
            'absolute inset-0 rounded-full border transition-colors duration-300',
            speakingActive
              ? 'border-white/20'
              : isListening
              ? 'border-white/15'
              : isPaused
              ? 'border-amber-500/25'
              : 'border-white/10'
          )}
        />

        {/* Avatar Surface */}
        <div className="relative w-full h-full rounded-full bg-[#121824] border border-white/10 overflow-hidden flex items-center justify-center">
          <HumanFace state={state} audioLevel={audioLevel} isSpeaking={speakingActive} />
        </div>
      </div>

      {/* Bottom Left: Interviewer Identifier Badge */}
      <div className="absolute bottom-3 left-3 z-20 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0a0a0a]/95 border border-[#262626] text-white/80 text-xs font-sans font-medium">
        <span className="flex items-center gap-1 text-white/50">
          <Volume2 className="w-3.5 h-3.5" />
        </span>
        <span>{interviewerName}</span>
      </div>

      {/* Bottom Right: Status Indicator Badge */}
      <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0a0a0a]/95 border border-[#262626] text-xs font-sans font-medium">
        <span
          className={cn(
            'flex items-center gap-1',
            isPaused ? 'text-amber-400' : 'text-white/60'
          )}
        >
          {speakingActive ? (
            <span className="flex items-center gap-0.5">
              <span className="w-1 h-2.5 bg-white/70 rounded-full animate-pulse" />
              <span className="w-1 h-3.5 bg-white/70 rounded-full animate-pulse delay-75" />
              <span className="w-1 h-2 bg-white/70 rounded-full animate-pulse delay-150" />
            </span>
          ) : isListening ? (
            <Mic className="w-3.5 h-3.5" />
          ) : isPaused ? (
            <span className="w-2 h-2 rounded-full bg-amber-400" />
          ) : (
            <span className="w-2 h-2 rounded-full bg-white/40" />
          )}
        </span>
        <span className={cn(isPaused ? 'text-amber-300' : 'text-white/70')}>{statusLabel}</span>
      </div>
    </div>
  );
};
