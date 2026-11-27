import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, ShieldAlert, ArrowLeft, ArrowRight, X } from 'lucide-react';
import type { TerminationReason } from '@/types/interview';

export interface ProctoringManagerProps {
  sessionId?: string | null;
  isTerminated: boolean;
  terminationReason: TerminationReason | null;
  warningLevel: 0 | 1 | 2;
  violationCount?: number;
  warningMessage?: string | null;
  isCameraOff?: boolean;
  isMicMuted?: boolean;
  onAcknowledgeWarning?: () => void;
  onResetInactivity: () => void;
  onReturnToDashboard: () => void;
  onViewResults?: () => void;
}

export const ProctoringManager: React.FC<ProctoringManagerProps> = ({
  isTerminated,
  terminationReason,
  warningLevel,
  violationCount = 0,
  warningMessage = null,
  onAcknowledgeWarning,
  onResetInactivity,
  onReturnToDashboard,
  onViewResults,
}) => {
  const getReasonDetails = (reason: TerminationReason | null) => {
    switch (reason) {
      case 'PROCTORING_LIMIT_EXCEEDED':
        return {
          title: 'Proctoring Limit Exceeded',
          message:
            'The interview was ended because the camera or microphone was intentionally disabled more than three times during the interview session.',
          subnote:
            'All answers submitted prior to termination have been saved. You can review your evaluation results or return to the dashboard.',
        };
      case 'MEDIA_FAILURE':
        return {
          title: 'Media Hardware Failure',
          message:
            'An unrecoverable media failure occurred during the interview session.',
          subnote: 'Completed answers have been saved.',
        };
      case 'PAGE_RELOAD':
        return {
          title: 'Session Reloaded',
          message:
            'The interview page was reloaded or refreshed. Per security guidelines, reloading an active session terminates the interview.',
          subnote: 'Completed answers have been saved.',
        };
      case 'TAB_SWITCH':
        return {
          title: 'Browser Tab Changed',
          message:
            'You switched tabs or left the active interview window. Leaving the active interview page terminates the session immediately.',
          subnote: 'Completed answers have been saved.',
        };
      case 'INACTIVITY':
        return {
          title: 'Inactivity Limit Exceeded',
          message:
            'The interview was ended because no candidate speech or activity was detected for an extended period after multiple warnings.',
          subnote: 'Completed answers have been saved.',
        };
      case 'USER_ENDED':
        return {
          title: 'Interview Concluded',
          message: 'The interview session was ended.',
          subnote: 'Completed answers have been saved.',
        };
      default:
        return {
          title: 'Session Terminated',
          message: 'This interview session has been ended and cannot be resumed.',
          subnote: 'Completed answers have been saved.',
        };
    }
  };

  const details = getReasonDetails(terminationReason);

  return (
    <>
      {/* 1. Device Proctoring Floating Warning Notification (Violations 1, 2, 3) */}
      <AnimatePresence>
        {!isTerminated && violationCount > 0 && violationCount < 4 && warningMessage && (
          <motion.div
            initial={{ opacity: 0, y: -20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -20, scale: 0.95 }}
            className="fixed top-14 left-1/2 -translate-x-1/2 z-50 max-w-lg w-[92vw] sm:w-auto"
          >
            <div
              className={`px-4 py-3 rounded-xl border flex items-center gap-3 text-xs font-mono select-none bg-[#0a0a0a] ${
                violationCount >= 3
                  ? 'border-rose-500/40 text-rose-200'
                  : 'border-amber-500/30 text-amber-200'
              }`}
            >
              <div
                className={`p-1.5 rounded-lg shrink-0 ${
                  violationCount >= 3
                    ? 'bg-rose-500/10 text-rose-400'
                    : 'bg-amber-500/10 text-amber-400'
                }`}
              >
                <AlertTriangle className="w-4 h-4" />
              </div>

              <div className="flex-1 text-left">
                <div className="font-bold uppercase tracking-wider text-[11px] flex items-center gap-2">
                  <span>Device Proctoring Warning</span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      violationCount >= 3
                        ? 'bg-rose-500/15 text-rose-300'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {violationCount}/4
                  </span>
                </div>
                <p className="opacity-90 leading-snug mt-0.5 text-[11px]">
                  {warningMessage}
                </p>
              </div>

              {onAcknowledgeWarning && (
                <button
                  type="button"
                  onClick={onAcknowledgeWarning}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-white/70 hover:text-white transition-colors cursor-pointer shrink-0"
                  aria-label="Dismiss warning"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 2. Inactivity Warning Modals (Warning 1 & Warning 2) */}
      <AnimatePresence>
        {!isTerminated && warningLevel > 0 && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-50 select-none"
          >
            <motion.div
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="w-full max-w-md p-6 sm:p-7 rounded-2xl bg-[#0a0a0a] border border-amber-500/30 text-left font-sans text-white"
            >
              <div className="flex items-center gap-3 text-amber-400 mb-4">
                <AlertTriangle className="w-6 h-6 shrink-0" />
                <h3 className="text-sm font-mono font-bold uppercase tracking-wider text-white">
                  INACTIVITY WARNING {warningLevel === 2 ? '(FINAL NOTICE)' : ''}
                </h3>
              </div>

              <p className="text-sm text-white/70 mb-6 leading-relaxed">
                Are you still there? We&apos;ve detected no candidate activity for 3 minutes. Please resume your interview to continue.
              </p>

              <div className="flex items-center justify-end font-mono text-xs">
                <button
                  type="button"
                  onClick={onResetInactivity}
                  className="px-5 py-2.5 rounded-lg bg-white text-black font-bold uppercase tracking-wider hover:bg-white/90 cursor-pointer transition-colors"
                >
                  RESUME INTERVIEW
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 3. Terminated Interview Full-Screen Security Guard */}
      <AnimatePresence>
        {isTerminated && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/90 flex items-center justify-center p-4 sm:p-6 z-50 select-none text-center font-sans"
          >
            <motion.div
              initial={{ scale: 0.9, y: 15 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.9 }}
              className="w-full max-w-lg p-8 sm:p-10 rounded-2xl bg-[#0a0a0a] border border-rose-500/25 flex flex-col items-center gap-5 text-white"
            >
              <div className="w-16 h-16 rounded-full bg-rose-500/10 border border-rose-500/25 flex items-center justify-center text-rose-400">
                <ShieldAlert className="w-8 h-8" />
              </div>

              <div>
                <div className="px-3 py-1 rounded-full bg-rose-500/10 text-rose-300 border border-rose-500/20 font-mono text-[10px] font-bold uppercase tracking-widest inline-block mb-3">
                  INTERVIEW TERMINATED
                </div>
                <h2 className="text-xl sm:text-2xl font-stardom tracking-tight">
                  {details.title}
                </h2>
              </div>

              <p className="text-xs sm:text-sm text-white/70 leading-relaxed max-w-md">
                {details.message}
              </p>

              {details.subnote && (
                <div className="p-3 rounded-lg bg-[#141414] border border-[#262626] text-[11px] text-white/60 font-mono max-w-md w-full">
                  {details.subnote}
                </div>
              )}

              <div className="pt-4 border-t border-[#1f1f1f] w-full flex flex-col sm:flex-row items-center justify-center gap-3 font-mono text-xs">
                <button
                  type="button"
                  onClick={onReturnToDashboard}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-lg border border-[#262626] hover:bg-white/5 text-white/80 hover:text-white font-bold uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>RETURN TO DASHBOARD</span>
                </button>
                {onViewResults && (
                  <button
                    type="button"
                    onClick={onViewResults}
                    className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-white text-black font-bold uppercase tracking-wider hover:bg-white/90 flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    <span>VIEW EVALUATION RESULTS</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
