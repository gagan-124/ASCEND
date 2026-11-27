import React, { useRef, useEffect } from 'react';
import { Video, VideoOff, Mic, MicOff, Signal, User, AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface CandidateCameraProps {
  stream: MediaStream | null;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  isCameraOff?: boolean;
  isMicMuted?: boolean;
  candidateName?: string;
  faceCount?: number;
  faceWarningMessage?: string | null;
  className?: string;
}

export const CandidateCamera: React.FC<CandidateCameraProps> = ({
  stream,
  videoRef: externalVideoRef,
  isCameraOff = false,
  isMicMuted = false,
  candidateName = 'You',
  faceCount,
  faceWarningMessage,
  className,
}) => {
  const internalVideoRef = useRef<HTMLVideoElement>(null);
  const activeVideoRef = externalVideoRef || internalVideoRef;

  const hasLiveVideoTrack = Boolean(
    stream &&
      stream.getVideoTracks().length > 0 &&
      stream.getVideoTracks()[0].readyState === 'live'
  );

  useEffect(() => {
    const videoElement = activeVideoRef.current;
    if (videoElement) {
      if (stream && !isCameraOff && hasLiveVideoTrack) {
        if (videoElement.srcObject !== stream) {
          videoElement.srcObject = stream;
        }
        videoElement.play().catch(() => {});
      } else {
        videoElement.srcObject = null;
      }
    }
    return () => {
      if (videoElement) {
        videoElement.srcObject = null;
      }
    };
  }, [stream, isCameraOff, hasLiveVideoTrack, activeVideoRef]);

  return (
    <div
      className={cn(
        'relative w-full h-full rounded-2xl bg-[#050505] border border-[#1e1e1e] overflow-hidden flex items-center justify-center select-none',
        className
      )}
    >
      {!isCameraOff && hasLiveVideoTrack ? (
        <video
          ref={activeVideoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover object-[center_70%] transform -scale-x-100"
        />
      ) : (
        <div className="flex flex-col items-center justify-center p-4 text-center text-xs text-white/60 space-y-2.5">
          <div className="w-16 h-16 rounded-full bg-[#141414] border border-[#262626] flex items-center justify-center">
            <User className="w-7 h-7 text-white/40" />
          </div>
          <div className="space-y-0.5">
            <span className="font-mono text-xs font-semibold text-white/80">
              {isCameraOff ? 'Camera Paused' : 'Audio Mode Active'}
            </span>
            <p className="text-[11px] text-white/40 font-sans">
              {isCameraOff
                ? 'Camera toggled off. Microphone remains active.'
                : 'Microphone & voice transcription are fully active.'}
            </p>
          </div>
        </div>
      )}

      {/* Top Center: Face Warning Alert Banner */}
      {faceWarningMessage && !isCameraOff && hasLiveVideoTrack && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 px-3 py-1.5 rounded-full bg-rose-600/95 border border-rose-400 text-white text-[11px] font-sans font-medium flex items-center gap-1.5 max-w-[90%] text-center">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 text-white" />
          <span className="truncate">{faceWarningMessage}</span>
          {typeof faceCount === 'number' && (
            <span className="opacity-80 text-[10px] font-mono">({faceCount} in view)</span>
          )}
        </div>
      )}

      {/* Top Right: Status Overlay Indicators */}
      <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#0a0a0a]/95 border border-[#262626] text-white/70 text-xs">
        <span title={isCameraOff || !hasLiveVideoTrack ? 'Camera Off (Audio Mode)' : 'Camera Active'}>
          {isCameraOff || !hasLiveVideoTrack ? (
            <VideoOff className="w-3.5 h-3.5 text-white/35" />
          ) : (
            <Video className="w-3.5 h-3.5 text-white/60" />
          )}
        </span>
        <span className="w-px h-3 bg-white/15" />
        <span title={isMicMuted ? 'Mic Muted' : 'Mic Active'}>
          {isMicMuted ? (
            <MicOff className="w-3.5 h-3.5 text-rose-400" />
          ) : (
            <Mic className="w-3.5 h-3.5 text-white/60" />
          )}
        </span>
        <span className="w-px h-3 bg-white/15" />
        <span title="Audio Signal: Connected" className="text-white/60">
          <Signal className="w-3.5 h-3.5" />
        </span>
      </div>

      {/* Bottom Left: Candidate Label */}
      <div className="absolute bottom-3 left-3 z-20 px-3 py-1.5 rounded-full bg-[#0a0a0a]/95 border border-[#262626] text-white/80 text-xs font-sans font-medium flex items-center gap-1.5">
        <span className="w-1.5 h-1.5 rounded-full bg-white/40" />
        <span>{candidateName}</span>
      </div>
    </div>
  );
};
