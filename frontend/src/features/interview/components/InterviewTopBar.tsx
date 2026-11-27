import React from 'react';
import { ShieldCheck, Wifi, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface InterviewTopBarProps {
  roleTitle?: string;
  interviewType?: string;
  elapsedSeconds: number;
  className?: string;
}

export const InterviewTopBar: React.FC<InterviewTopBarProps> = ({
  roleTitle = 'Business Development (Sales)',
  interviewType = 'Mock Interview',
  elapsedSeconds,
  className,
}) => {
  // Format elapsed time as HH:MM:SS
  const formatTime = (seconds: number) => {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs
      .toString()
      .padStart(2, '0')}`;
  };

  return (
    <header
      className={cn(
        'w-full h-12 px-4 flex items-center justify-between gap-4 font-sans select-none shrink-0 z-30 bg-[#000000] border-b border-[#1c1c1c]',
        className
      )}
    >
      {/* Left: Role Info */}
      <div className="flex items-center gap-2.5">
        <span className="text-sm sm:text-base font-semibold text-white tracking-tight truncate max-w-[260px] sm:max-w-[420px]">
          {roleTitle}
        </span>
        <span className="px-2 py-0.5 rounded-md bg-[#141414] border border-[#262626] text-[10px] text-white/60 font-mono font-medium shrink-0">
          {interviewType}
        </span>
      </div>

      {/* Center: Escape Key Status Indicator */}
      <div className="hidden md:flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#0a0a0a] border border-[#1f1f1f] text-[11px] text-white/50 font-sans">
        <span>Press</span>
        <kbd className="px-1.5 py-0.5 rounded bg-[#141414] border border-[#262626] text-white/80 text-[10px] font-mono font-semibold">
          Esc
        </kbd>
        <span>to end interview</span>
      </div>

      {/* Right: Live Session Status & Timer */}
      <div className="flex items-center gap-4 text-xs">
        {/* Recording Indicator */}
        <div className="flex items-center gap-1.5 text-white/60">
          <span className="w-2 h-2 rounded-full bg-rose-500" />
          <span className="font-medium text-[11px]">Recording</span>
        </div>

        {/* Proctoring Active Badge */}
        <div className="flex items-center gap-1.5 text-white/60">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span className="font-medium text-[11px]">Proctoring Active</span>
        </div>

        {/* Signal Strength Icon */}
        <div className="text-white/40" title="Network Connection: Stable">
          <Wifi className="w-3.5 h-3.5" />
        </div>

        {/* Session Timer Pill */}
        <div className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#0a0a0a] border border-[#1f1f1f] text-white font-mono text-xs font-semibold">
          <Clock className="w-3.5 h-3.5 text-white/50" />
          <span>{formatTime(elapsedSeconds)}</span>
        </div>
      </div>
    </header>
  );
};
