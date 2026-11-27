import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Camera,
  Mic,
  CheckCircle2,
  AlertCircle,
  Video,
  VideoOff,
  MicOff,
  RotateCcw,
  ArrowRight,
  ShieldCheck,
  Sparkles,
  Volume2,
  MessageSquare,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useUserMedia } from '../hooks/useUserMedia';
import { useAudioMeter } from '../hooks/useAudioMeter';
import { useFaceDetection } from '../hooks/useFaceDetection';

export interface PreFlightDeviceCheckProps {
  onComplete: () => Promise<void> | void;
  onCancel: () => void;
  className?: string;
  media?: ReturnType<typeof useUserMedia>;
}

export const PreFlightDeviceCheck: React.FC<PreFlightDeviceCheckProps> = ({
  onComplete,
  onCancel,
  className,
  media,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasAcknowledgedGuidelines, setHasAcknowledgedGuidelines] = useState(false);

  const localMedia = useUserMedia();
  const activeMedia = media || localMedia;
  const {
    stream,
    cameraGranted,
    micGranted,
    isMicHardwareMuted,
    cameraError,
    micError,
    isLoading,
    devices,
    selectedCameraId,
    selectedMicId,
    requestMedia,
    stopTracks,
  } = activeMedia;

  const {
    audioLevel,
    isTesting,
    countdown,
    testPassed,
    errorMessage: audioTestError,
    startMicTest,
    resetTest,
    cleanupAudio,
  } = useAudioMeter(stream);

  // Request media on mount if not already established
  useEffect(() => {
    const hasLiveAudio = Boolean(
      stream && stream.getAudioTracks().length > 0 && stream.getAudioTracks()[0].readyState === 'live'
    );
    if (!hasLiveAudio) {
      requestMedia();
    }
  }, [requestMedia, stream]);

  // Keep a ref to media prop to avoid running unmount cleanup during state updates
  const mediaPropRef = useRef(media);
  useEffect(() => {
    mediaPropRef.current = media;
  }, [media]);

  // Guarantee complete unmount cleanup when candidate navigates back or exits
  useEffect(() => {
    return () => {
      cleanupAudio();
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      if (!mediaPropRef.current) {
        stopTracks();
      }
    };
  }, [cleanupAudio, stopTracks]);

  // Connect MediaStream to video element if video track is available
  useEffect(() => {
    const videoElement = videoRef.current;
    if (videoElement) {
      if (stream && stream.getVideoTracks().length > 0) {
        if (videoElement.srcObject !== stream) {
          videoElement.srcObject = stream;
        }
        videoElement.play().catch((err) => {
          console.warn('[PreFlight] Video playback error:', err);
        });
      } else {
        videoElement.srcObject = null;
      }
    }
  }, [stream]);

  const handleDeviceChange = (type: 'camera' | 'mic', deviceId: string) => {
    resetTest();
    if (type === 'camera') {
      requestMedia(deviceId, selectedMicId);
    } else {
      requestMedia(selectedCameraId, deviceId);
    }
  };

  const handleRetryPermissions = () => {
    resetTest();
    requestMedia(selectedCameraId, selectedMicId);
  };

  const handleContinue = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    cleanupAudio();
    if (!mediaPropRef.current) {
      stopTracks();
    }

    try {
      await onComplete();
    } catch {
      setIsSubmitting(false);
    }
  };

  const handleCancel = () => {
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    cleanupAudio();
    stopTracks();
    onCancel();
  };

  const isCameraReady =
    cameraGranted &&
    !cameraError &&
    Boolean(stream && stream.getVideoTracks().length > 0 && stream.getVideoTracks()[0].readyState === 'live');

  const {
    faceState,
    guidanceMessage: faceGuidanceMessage,
    isReady: isFaceReady,
    faceCount,
  } = useFaceDetection({
    stream,
    videoRef,
    enabled: isCameraReady,
    requiredConsecutiveFrames: 8,
    detectionIntervalMs: 150,
  });

  const isMicReady =
    micGranted &&
    !isMicHardwareMuted &&
    Boolean(stream && stream.getAudioTracks().length > 0 && stream.getAudioTracks()[0].readyState === 'live');

  // Camera, exactly ONE verified face, mic test pass, and guidelines acknowledgment are strictly required
  const isAllReady = isMicReady && testPassed === true && isCameraReady && isFaceReady && hasAcknowledgedGuidelines;

  const cameras = devices.filter((d) => d.kind === 'videoinput');
  const mics = devices.filter((d) => d.kind === 'audioinput');

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25, ease: 'easeOut' }}
      className={cn(
        'w-full h-full flex flex-col bg-[#000000] text-white select-none font-sans',
        className
      )}
    >
      {/* Top Protocol Header (Fixed) */}
      <header className="w-full border-b border-[#1c1c1c] bg-[#050505] px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="p-1.5 rounded-lg bg-white/5 text-white">
            <Sparkles className="w-4 h-4 text-white/60" />
          </div>
          <div>
            <h1 className="text-xs sm:text-sm font-mono font-bold uppercase tracking-widest text-white">
              PRE-FLIGHT HARDWARE VERIFICATION
            </h1>
            <p className="text-[11px] font-sans text-white/60">
              ASCEND interactive microphone &amp; audio calibration
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded-full bg-[#0a0a0a] border border-[#222222] text-[10px] font-mono text-white/70">
            <span className="w-1.5 h-1.5 rounded-full bg-white/50" />
            <span>Interactive Sensor Calibrator</span>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="text-xs font-mono font-medium text-white/70 hover:text-white px-3 py-1.5 rounded-lg border border-[#222222] hover:bg-[#141414] transition-colors cursor-pointer"
          >
            Cancel &amp; Exit
          </button>
        </div>
      </header>

      {/* Main Viewport Content - Responsive 2-Column Desktop Grid */}
      <div className="flex-1 min-h-0 w-full max-w-[1680px] mx-auto px-4 sm:px-6 lg:px-8 py-3 sm:py-4 grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 overflow-y-auto lg:overflow-hidden items-stretch">
        {/* LEFT COLUMN: Camera Preview & Microphone Test */}
        <div className="lg:col-span-7 flex flex-col gap-3.5 min-h-0 justify-between">
          {/* SECTION 1: CAMERA & FACE VERIFICATION (REQUIRED) */}
          <section className="flex flex-col gap-2.5 p-3.5 sm:p-4 rounded-xl bg-[#080808] border border-[#1e1e1e] flex-1 min-h-0">
            <div className="flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2">
                <Camera className="w-4 h-4 text-white/80" />
                <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-white">
                  1. CAMERA &amp; FACE VERIFICATION <span className="text-[10px] text-white/40 font-normal">(REQUIRED)</span>
                </h2>
              </div>

              {!isCameraReady ? (
                cameraError ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-300 border border-rose-500/25 text-[10px] font-mono font-semibold uppercase">
                    <VideoOff className="w-3 h-3" />
                    Camera Error
                  </span>
                ) : isLoading ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#141414] text-white/60 border border-[#262626] text-[10px] font-mono font-semibold uppercase">
                    <span className="w-1.5 h-1.5 rounded-full bg-white/50" />
                    Detecting Camera...
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/25 text-[10px] font-mono font-semibold uppercase">
                    <Video className="w-3 h-3" />
                    Camera Required
                  </span>
                )
              ) : isFaceReady ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#141414] text-white/80 border border-[#262626] text-[10px] font-mono font-semibold uppercase">
                  <CheckCircle2 className="w-3 h-3" />
                  Face Verified
                </span>
              ) : faceState === 'NO_FACE' ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-300 border border-rose-500/25 text-[10px] font-mono font-semibold uppercase">
                  <AlertCircle className="w-3 h-3" />
                  No Face Detected
                </span>
              ) : faceState === 'MULTIPLE_FACES' ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-300 border border-rose-500/25 text-[10px] font-mono font-semibold uppercase">
                  <AlertCircle className="w-3 h-3" />
                  Multiple Faces Detected
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#141414] text-white/60 border border-[#262626] text-[10px] font-mono font-semibold uppercase">
                  <span className="w-1.5 h-1.5 rounded-full bg-white/50" />
                  Verifying Face...
                </span>
              )}
            </div>

            {/* Video Preview Canvas Surface */}
            <div className="relative w-full flex-1 min-h-[180px] max-h-[300px] aspect-video rounded-xl bg-[#000000] border border-[#1e1e1e] overflow-hidden flex items-center justify-center mx-auto">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className={cn(
                  'w-full h-full object-cover object-[center_70%] transform -scale-x-100',
                  !isCameraReady && 'hidden'
                )}
              />

              {!isCameraReady && (
                <div className="flex flex-col items-center justify-center p-6 text-center gap-2">
                  <Video className="w-8 h-8 text-white/30" />
                  <p className="text-xs text-white/60 max-w-xs">
                    {cameraError
                      ? 'Camera unavailable or permission denied. Camera is required to verify face presence before proceeding.'
                      : isLoading
                      ? 'Connecting to camera hardware...'
                      : 'Camera is required for candidate verification. Please allow camera access.'}
                  </p>
                  <button
                    type="button"
                    onClick={handleRetryPermissions}
                    disabled={isLoading}
                    className="mt-1 px-3 py-1.5 rounded-lg bg-[#141414] border border-[#222222] text-white text-xs font-mono font-medium hover:bg-[#1a1a1a] disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                  >
                    <RotateCcw className={cn('w-3.5 h-3.5', isLoading && 'animate-spin')} />
                    <span>{isLoading ? 'Connecting...' : 'Check / Enable Camera'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Face Presence Status Guidance Banner */}
            {isCameraReady && (
              <div
                className={cn(
                  'px-3 py-2 rounded-lg border text-xs font-sans flex items-center justify-between gap-2 transition-all',
                  isFaceReady
                    ? 'bg-[#101010] border-white/15 text-white/80'
                    : faceState === 'NO_FACE' || faceState === 'MULTIPLE_FACES'
                    ? 'bg-[#140d0d] border-rose-500/25 text-rose-200'
                    : 'bg-[#0f0f0f] border-[#262626] text-white/60'
                )}
              >
                <div className="flex items-center gap-2">
                  {isFaceReady ? (
                    <CheckCircle2 className="w-4 h-4 text-white/70 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  )}
                  <span className="font-medium text-[11px] sm:text-xs leading-snug">
                    {faceGuidanceMessage}
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono shrink-0 bg-white/5 border border-white/10 text-white/70">
                  {faceCount} {faceCount === 1 ? 'face' : 'faces'} detected
                </span>
              </div>
            )}

            {/* Optional Camera Selector */}
            {cameras.length > 1 && (
              <div className="flex items-center gap-2 pt-0.5 text-xs shrink-0">
                <span className="text-[11px] font-mono text-white/50 shrink-0">Camera:</span>
                <select
                  value={selectedCameraId}
                  onChange={(e) => handleDeviceChange('camera', e.target.value)}
                  className="w-full p-1.5 rounded-lg bg-[#000000] border border-[#222222] text-xs font-sans text-white"
                >
                  {cameras.map((cam) => (
                    <option key={cam.deviceId} value={cam.deviceId}>
                      {cam.label || `Camera ${cam.deviceId.slice(0, 5)}`}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </section>

          {/* SECTION 2: MICROPHONE VERIFICATION & 10-SECOND TEST */}
          <section className="flex flex-col gap-2.5 p-3.5 sm:p-4 rounded-xl bg-[#080808] border border-[#1e1e1e] shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mic className="w-4 h-4 text-white/80" />
                <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-white">
                  2. MICROPHONE TEST (10-SEC DETECTOR)
                </h2>
              </div>

              {testPassed === true ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#141414] text-white/80 border border-[#262626] text-[10px] font-mono font-semibold uppercase">
                  <CheckCircle2 className="w-3 h-3" />
                  Microphone Passed
                </span>
              ) : isMicReady ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#141414] text-white/70 border border-[#222222] text-[10px] font-mono font-semibold uppercase">
                  {isTesting ? `Testing (${countdown}s)` : 'Action Required'}
                </span>
              ) : micError ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-300 border border-rose-500/25 text-[10px] font-mono font-semibold uppercase">
                  <AlertCircle className="w-3 h-3" />
                  Mic Error
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#141414] text-white/70 border border-[#222222] text-[10px] font-mono font-semibold uppercase">
                  {isLoading ? 'Connecting Mic...' : 'Action Required'}
                </span>
              )}
            </div>

            <p className="text-xs text-white/70">
              Speak a few words naturally so ASCEND can calibrate your audio level. No test audio is recorded or stored.
            </p>

            {micError && !isMicReady && (
              <div className="p-2.5 rounded-lg bg-[#140d0d] border border-rose-500/25 text-rose-200 text-xs flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                <div className="space-y-1">
                  <span className="font-semibold block font-mono text-[11px] uppercase tracking-wide">
                    Microphone Access Error
                  </span>
                  <p className="text-[11px] opacity-90 font-sans leading-relaxed">
                    {micError}
                  </p>
                  <button
                    type="button"
                    onClick={handleRetryPermissions}
                    className="px-2.5 py-1 rounded bg-white hover:bg-white/90 text-black font-mono text-[10px] font-bold uppercase tracking-wider cursor-pointer mt-1"
                  >
                    Retry Microphone
                  </button>
                </div>
              </div>
            )}

            {isMicHardwareMuted && (
              <div className="p-2.5 rounded-lg bg-[#141008] border border-amber-500/25 text-amber-200 text-xs flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                <div className="space-y-0.5">
                  <span className="font-semibold block font-mono text-[11px] uppercase tracking-wide">
                    Microphone Muted by System / Hardware Switch
                  </span>
                  <p className="text-[11px] opacity-90 font-sans leading-relaxed">
                    Browser microphone permission is granted, but your microphone input is currently muted at the OS or hardware level. Press your laptop microphone mute key or check Windows Privacy Settings to enable signal.
                  </p>
                </div>
              </div>
            )}

            {/* Real-time Audio Level Bar Meter */}
            <div className="w-full h-2.5 rounded-full bg-[#141414] border border-[#222222] overflow-hidden relative">
              <div
                className={cn(
                  'h-full transition-all duration-75',
                  audioLevel > 50
                    ? 'bg-white/80'
                    : audioLevel > 15
                    ? 'bg-white/60'
                    : 'bg-white/30'
                )}
                style={{ width: `${audioLevel}%` }}
              />
            </div>

            {/* Test Action / Status Display */}
            <div className="flex items-center justify-between pt-0.5">
              {!isTesting && testPassed === null && (
                <button
                  type="button"
                  disabled={!isMicReady || isTesting}
                  onClick={startMicTest}
                  className="px-4 py-2 rounded-lg bg-white text-black text-xs font-mono font-bold uppercase tracking-wider hover:bg-white/90 disabled:opacity-50 cursor-pointer flex items-center gap-2"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>START 10-SEC MIC TEST</span>
                </button>
              )}

              {isTesting && (
                <div className="flex items-center gap-3 text-xs font-mono">
                  <div className="w-7 h-7 rounded-full border-2 border-white border-t-transparent animate-spin flex items-center justify-center font-bold text-[11px] text-white">
                    {countdown}
                  </div>
                  <span className="text-white animate-pulse font-semibold">
                    SPEAK NOW ({countdown}s)...
                  </span>
                </div>
              )}

              {testPassed === false && !isTesting && (
                <div className="flex items-center gap-3">
                  <span className="text-xs text-rose-400 font-medium flex items-center gap-1.5">
                    <MicOff className="w-3.5 h-3.5" />
                    {audioTestError || 'No speech detected.'}
                  </span>
                  <button
                    type="button"
                    onClick={startMicTest}
                    className="px-3 py-1.5 rounded-lg border border-[#222222] bg-[#141414] hover:bg-[#1a1a1a] text-xs font-mono font-semibold uppercase flex items-center gap-1.5 cursor-pointer text-white"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Retry Test</span>
                  </button>
                </div>
              )}

              {testPassed === true && !isTesting && (
                <p className="text-xs text-white/80 font-medium flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-white/70" />
                  Audio signal confirmed. Microphone ready for interview.
                </p>
              )}
            </div>

            {/* Optional Mic Selector */}
            {mics.length > 1 && (
              <div className="flex items-center gap-2 pt-0.5 text-xs">
                <span className="text-[11px] font-mono text-white/50 shrink-0">Microphone:</span>
                <select
                  value={selectedMicId}
                  onChange={(e) => handleDeviceChange('mic', e.target.value)}
                  className="w-full p-1.5 rounded-lg bg-[#000000] border border-[#222222] text-xs font-sans text-white"
                >
                  {mics.map((m) => (
                    <option key={m.deviceId} value={m.deviceId}>
                      {m.label || `Microphone ${m.deviceId.slice(0, 5)}`}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN: Interview Guidelines & Consent */}
        <div className="lg:col-span-5 flex flex-col gap-3.5 min-h-0 justify-between">
          {/* SECTION 3: INTERVIEW GUIDELINES */}
          <section className="flex flex-col gap-3 p-3.5 sm:p-4 rounded-xl bg-[#080808] border border-[#1e1e1e] flex-1 min-h-0 justify-between">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-white/60" />
                <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-white">
                  3. INTERVIEW GUIDELINES
                </h2>
              </div>
              <p className="text-xs text-white/60 leading-relaxed font-sans">
                Review interactive session standards. ASCEND supports both voice and text throughout your interview.
              </p>
            </div>

            {/* Guidelines Cards Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2 pt-1">
              <div className="flex items-start gap-2.5 p-2 rounded-lg bg-[#0a0a0a] border border-[#1c1c1c] text-xs">
                <Mic className="w-3.5 h-3.5 text-white/50 shrink-0 mt-0.5" />
                <span className="text-white/80 text-[11px] leading-snug">
                  1. Voice Input: Speak naturally; IRA listens and transcribes in real-time.
                </span>
              </div>
              <div className="flex items-start gap-2.5 p-2 rounded-lg bg-[#0a0a0a] border border-[#1c1c1c] text-xs">
                <MessageSquare className="w-3.5 h-3.5 text-white/50 shrink-0 mt-0.5" />
                <span className="text-white/80 text-[11px] leading-snug">
                  2. Text Input: Type answers or edit voice drafts in the chat panel anytime.
                </span>
              </div>
              <div className="flex items-start gap-2.5 p-2 rounded-lg bg-[#0a0a0a] border border-[#1c1c1c] text-xs">
                <Sparkles className="w-3.5 h-3.5 text-white/50 shrink-0 mt-0.5" />
                <span className="text-white/80 text-[11px] leading-snug">
                  3. Commands: Say or type &quot;repeat&quot;, &quot;clarify&quot;, &quot;pause&quot;, or &quot;skip&quot; whenever needed.
                </span>
              </div>
              <div className="flex items-start gap-2.5 p-2 rounded-lg bg-[#0a0a0a] border border-[#1c1c1c] text-xs">
                <Camera className="w-3.5 h-3.5 text-white/50 shrink-0 mt-0.5" />
                <span className="text-white/80 text-[11px] leading-snug">
                  4. Camera &amp; Face Presence Required: An active camera with exactly one visible face is required for this screening.
                </span>
              </div>
              <div className="flex items-start gap-2.5 p-2 rounded-lg bg-[#0a0a0a] border border-[#1c1c1c] text-xs">
                <Volume2 className="w-3.5 h-3.5 text-white/50 shrink-0 mt-0.5" />
                <span className="text-white/80 text-[11px] leading-snug">
                  5. Thoughtful Answers: Focus on your thought process, architecture, and trade-offs.
                </span>
              </div>
              <div className="flex items-start gap-2.5 p-2 rounded-lg bg-[#0a0a0a] border border-[#1c1c1c] text-xs">
                <ShieldCheck className="w-3.5 h-3.5 text-white/50 shrink-0 mt-0.5" />
                <span className="text-white/80 text-[11px] leading-snug">
                  6. Session Integrity: Results are scored on technical merit and depth.
                </span>
              </div>
            </div>

            {/* Privacy Guarantee Note */}
            <div className="p-2.5 rounded-lg bg-[#0a0a0a] border border-[#1c1c1c] text-[11px] text-white/70 flex items-start gap-2">
              <ShieldCheck className="w-3.5 h-3.5 text-white/50 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                <strong className="text-white font-semibold">Privacy Guaranteed:</strong> Your interview session is private. Voice and text interactions are used solely to assess technical performance and provide detailed feedback. Face presence is checked locally in-browser only.
              </p>
            </div>

            {/* Guidelines & Terms Acknowledgment */}
            <div className="p-3 rounded-xl bg-[#0a0a0a] border border-[#262626] mt-1">
              <label htmlFor="preflight-proctoring-consent" className="flex items-start gap-2.5 cursor-pointer text-xs text-white/90 leading-relaxed font-sans">
                <input
                  id="preflight-proctoring-consent"
                  type="checkbox"
                  checked={hasAcknowledgedGuidelines}
                  onChange={(e) => setHasAcknowledgedGuidelines(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[#333333] bg-[#000000] text-white focus:ring-white/40 shrink-0 accent-white cursor-pointer"
                />
                <span>
                  I acknowledge the interview guidelines and standards in accordance with the{' '}
                  <Link to="/privacy" target="_blank" className="font-semibold text-white underline hover:text-white/80">
                    Privacy Policy
                  </Link>{' '}
                  and{' '}
                  <Link to="/terms" target="_blank" className="font-semibold text-white underline hover:text-white/80">
                    Terms &amp; Conditions
                  </Link>
                  .
                </span>
              </label>
            </div>
          </section>
        </div>
      </div>

      {/* FOOTER & CONTINUE BUTTON (Fixed Bottom Action Area) */}
      <footer className="w-full border-t border-[#1c1c1c] bg-[#050505] px-4 sm:px-6 lg:px-8 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-1.5 text-[11px] font-mono text-white/50">
            <ShieldCheck className="w-3.5 h-3.5 text-white/50" />
            <span>Hardware &amp; Face Verification • Camera &amp; Microphone Active</span>
          </div>
          {!isAllReady ? (
            <span className="text-[11px] font-mono text-amber-400 font-semibold uppercase tracking-wide flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              {!isCameraReady
                ? 'Camera required — enable camera to continue'
                : !isFaceReady
                ? faceGuidanceMessage || 'Face presence verification required'
                : !isMicReady
                ? micError
                  ? `Microphone error: ${micError}`
                  : 'Microphone check pending — grant microphone permission'
                : testPassed !== true
                ? 'Complete & pass 10-sec Mic Test to continue'
                : !hasAcknowledgedGuidelines
                ? 'Acknowledge guidelines to continue'
                : 'Hardware calibration in progress'}
            </span>
          ) : (
            <span className="text-[11px] font-mono text-white/70 font-semibold uppercase tracking-wide flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-white/70" />
              Pre-flight hardware &amp; face verification satisfied
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 self-end sm:self-auto">
          <button
            type="button"
            onClick={handleCancel}
            className="h-10 px-4 rounded-xl border border-[#222222] bg-[#0a0a0a] hover:bg-[#141414] text-xs font-mono font-medium text-white/80 hover:text-white transition-all cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!isAllReady || isSubmitting}
            onClick={handleContinue}
            className={cn(
              'h-10 px-6 rounded-xl font-mono text-xs font-bold uppercase tracking-widest text-black bg-white',
              'hover:bg-white/90 active:scale-[0.99] transition-all flex items-center justify-center gap-2 cursor-pointer',
              'disabled:opacity-40 disabled:cursor-not-allowed disabled:bg-white/20 disabled:text-white/40'
            )}
          >
            <span>{isSubmitting ? 'CREATING INTERVIEW SESSION...' : 'CONTINUE TO INTERVIEW'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </footer>
    </motion.div>
  );
};
