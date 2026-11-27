import React from 'react';
import { Mic, MicOff, Video, VideoOff, PhoneOff, ChevronUp } from 'lucide-react';
import { cn } from '@/lib/utils';
import { VoicePoweredOrb } from './VoicePoweredOrb';
import type { InterviewState } from '@/config/interviewConfig';

export interface InterviewBottomControlsProps {
  isMicMuted: boolean;
  isCameraOff: boolean;
  roomState: InterviewState;
  audioLevel?: number;
  isSpeaking?: boolean;
  isCandidateSpeaking?: boolean;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  onEndSession: () => void;
  onTogglePause?: () => void;
  className?: string;
}

export const InterviewBottomControls: React.FC<InterviewBottomControlsProps> = ({
  isMicMuted,
  isCameraOff,
  roomState,
  audioLevel = 0,
  isSpeaking = false,
  isCandidateSpeaking = false,
  onToggleMic,
  onToggleCamera,
  onEndSession,
  className,
}) => {
  return (
    <div
      className={cn(
        'relative w-full px-4 py-2 flex items-center justify-between font-sans select-none z-50 pointer-events-auto shrink-0 bg-[#000000]',
        className
      )}
    >
      {/* Left Control Group: Mic & Camera */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleMic}
          className={cn(
            'h-10 px-3.5 rounded-lg border flex items-center gap-2 text-xs font-medium transition-colors cursor-pointer',
            isMicMuted
              ? 'bg-rose-500/10 border-rose-500/30 text-rose-300 hover:bg-rose-500/15'
              : 'bg-[#0a0a0a] border-[#262626] text-white/90 hover:bg-[#141414] hover:text-white'
          )}
          title={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
        >
          {isMicMuted ? (
            <MicOff className="w-4 h-4 text-rose-400" />
          ) : (
            <Mic className="w-4 h-4 text-white/70" />
          )}
          <span>Mic</span>
          <ChevronUp className="w-3 h-3 opacity-50" />
        </button>

        <button
          type="button"
          onClick={onToggleCamera}
          className={cn(
            'h-10 px-3.5 rounded-lg border flex items-center gap-2 text-xs font-medium transition-colors cursor-pointer',
            isCameraOff
              ? 'bg-rose-500/10 border-rose-500/30 text-rose-300 hover:bg-rose-500/15'
              : 'bg-[#0a0a0a] border-[#262626] text-white/90 hover:bg-[#141414] hover:text-white'
          )}
          title={isCameraOff ? 'Turn camera on' : 'Turn camera off'}
        >
          {isCameraOff ? (
            <VideoOff className="w-4 h-4 text-rose-400" />
          ) : (
            <Video className="w-4 h-4 text-white/70" />
          )}
          <span>Camera</span>
          <ChevronUp className="w-3 h-3 opacity-50" />
        </button>
      </div>

      {/* Center: VoicePoweredOrb */}
      <div className="absolute left-1/2 -translate-x-1/2 -top-12 sm:-top-14 pointer-events-auto">
        <VoicePoweredOrb
          voiceLevel={audioLevel}
          isSpeaking={isSpeaking}
          isCandidateSpeaking={isCandidateSpeaking}
          state={roomState}
          size={72}
        />
      </div>

      {/* Right Control Group: End Session */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onEndSession}
          className="h-10 px-4 rounded-lg bg-[#1a0d0d] hover:bg-[#241111] border border-rose-500/30 text-rose-300 hover:text-rose-200 font-medium text-xs flex items-center gap-2 transition-colors cursor-pointer"
        >
          <PhoneOff className="w-4 h-4" />
          <span>End Session</span>
        </button>
      </div>
    </div>
  );
};
