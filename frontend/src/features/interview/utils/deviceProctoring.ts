import type { TerminationReason } from '@/types/interview';

export interface DeviceProctoringOptions {
  sessionId?: string | null;
  maxViolations?: number; // default: 4 (threshold is > 3, so violation 4 terminates)
  onViolation?: (violationCount: number, message: string) => void;
  onTerminated?: (reason: TerminationReason) => void;
  persistState?: boolean; // default: true
}

export interface ViolationResult {
  isNewViolation: boolean;
  violationCount: number;
  isTerminated: boolean;
  warningMessage: string;
}

/**
 * Limited Device-State Proctoring Tracker.
 *
 * Implements non-invasive, device-state-only proctoring for ordinary interviews.
 *
 * Rules:
 * 1. Camera is optional at setup. Starting without a camera is never a violation.
 * 2. If camera is enabled/armed during interview, intentional disable actions are recorded.
 * 3. Deliberate microphone muting during active interview is recorded.
 * 4. Combined counter for deliberate camera and microphone disabling.
 * 5. Violations 1, 2, 3 issue escalating warnings; violation 4 terminates with PROCTORING_LIMIT_EXCEEDED.
 * 6. Repeated polling of an already disabled device does NOT increment the counter.
 * 7. Re-enabling the device does NOT erase previous violations.
 * 8. Accidental hardware disconnects, permission errors, network issues, IRA speech pauses,
 *    and tab switches NEVER count as intentional device disabling.
 * 9. Violation state survives React rerenders, component remounts, and page refreshes.
 */
export class DeviceProctoringTracker {
  private sessionId: string | null = null;
  private violationCount = 0;
  private acknowledgedViolationIndex = 0;
  private maxViolations: number;
  private cameraArmed = false;
  private isCameraDisabledReported = false;
  private isMicDisabledReported = false;
  private isFaceViolationReported = false;
  private lastFaceViolationTimestamp = 0;
  private faceAbsenceCooldownMs = 8000;
  private lastCameraDisableTime = 0;
  private lastMicDisableTime = 0;
  private isTerminated = false;
  private persistState = true;
  private onViolation?: (violationCount: number, message: string) => void;
  private onTerminated?: (reason: TerminationReason) => void;

  constructor(options: DeviceProctoringOptions = {}) {
    this.sessionId = options.sessionId ?? null;
    this.maxViolations = options.maxViolations ?? 4;
    this.persistState = options.persistState ?? true;
    this.onViolation = options.onViolation;
    this.onTerminated = options.onTerminated;

    this.rehydrateFromStorage();
  }

  setSessionId(sessionId: string | null): void {
    if (this.sessionId === sessionId) return;
    this.sessionId = sessionId;
    this.rehydrateFromStorage();
  }

  getViolationCount(): number {
    return this.violationCount;
  }

  acknowledgeWarning(): void {
    this.acknowledgedViolationIndex = this.violationCount;
    this.persist();
  }

  getAcknowledgedViolationIndex(): number {
    return this.acknowledgedViolationIndex;
  }

  isInterviewTerminated(): boolean {
    return this.isTerminated;
  }

  isCameraArmed(): boolean {
    return this.cameraArmed;
  }

  isCameraDisabledReportedState(): boolean {
    return this.isCameraDisabledReported;
  }

  isMicDisabledReportedState(): boolean {
    return this.isMicDisabledReported;
  }

  isFaceViolationReportedState(): boolean {
    return this.isFaceViolationReported;
  }

  getIsTerminated(): boolean {
    return this.isTerminated;
  }

  getLastWarningMessage(): string | null {
    if (this.isTerminated) {
      return 'Interview terminated: Camera or microphone was intentionally disabled more than three times.';
    }
    // If the candidate has already dismissed the warning for the current violationCount, do NOT show it again
    if (this.acknowledgedViolationIndex >= this.violationCount) {
      return null;
    }
    if (this.violationCount === 1) {
      return 'Proctoring warning 1/4: Camera or microphone intentionally disabled. Please keep your devices active.';
    }
    if (this.violationCount === 2) {
      return 'Proctoring warning 2/4: Another device violation has been recorded.';
    }
    if (this.violationCount === 3) {
      return 'Proctoring warning 3/4: Final warning. One more intentional disable action will terminate the interview.';
    }
    return null;
  }

  /**
   * Arms camera monitoring when camera is verified active/enabled.
   */
  armCamera(): void {
    this.cameraArmed = true;
    this.isCameraDisabledReported = false;
    this.persist();
  }

  /**
   * Re-enables camera monitoring after candidate turns camera back on.
   * Does NOT erase existing violations.
   */
  reEnableCamera(): void {
    this.cameraArmed = true;
    this.isCameraDisabledReported = false;
    this.lastCameraDisableTime = 0;
    this.persist();
  }

  /**
   * Re-arms microphone monitoring after candidate genuinely unmutes.
   * Does NOT erase existing violations.
   */
  reEnableMic(): void {
    this.isMicDisabledReported = false;
    this.lastMicDisableTime = 0;
    this.persist();
  }

  /**
   * Records a candidate-initiated deliberate camera disable action during an active interview.
   */
  recordIntentionalCameraDisable(): ViolationResult {
    if (this.isTerminated) {
      return { isNewViolation: false, violationCount: this.violationCount, isTerminated: true, warningMessage: '' };
    }

    // Camera was never enabled in this interview -> not a violation
    if (!this.cameraArmed) {
      return { isNewViolation: false, violationCount: this.violationCount, isTerminated: false, warningMessage: '' };
    }

    const now = Date.now();
    if (this.lastCameraDisableTime > 0 && now - this.lastCameraDisableTime < 400) {
      return { isNewViolation: false, violationCount: this.violationCount, isTerminated: false, warningMessage: '' };
    }

    // Already reported for this continuous disable cycle
    if (this.isCameraDisabledReported) {
      return { isNewViolation: false, violationCount: this.violationCount, isTerminated: false, warningMessage: '' };
    }

    this.lastCameraDisableTime = now;
    this.isCameraDisabledReported = true;
    this.violationCount += 1;
    this.persist();

    return this.processViolation('Camera');
  }

  /**
   * Records a candidate-initiated deliberate microphone mute/disable action during an active interview.
   */
  recordIntentionalMicDisable(): ViolationResult {
    if (this.isTerminated) {
      return { isNewViolation: false, violationCount: this.violationCount, isTerminated: true, warningMessage: '' };
    }

    const now = Date.now();
    if (this.lastMicDisableTime > 0 && now - this.lastMicDisableTime < 400) {
      return { isNewViolation: false, violationCount: this.violationCount, isTerminated: false, warningMessage: '' };
    }

    // Already reported for this continuous disable cycle
    if (this.isMicDisabledReported) {
      return { isNewViolation: false, violationCount: this.violationCount, isTerminated: false, warningMessage: '' };
    }

    this.lastMicDisableTime = now;
    this.isMicDisabledReported = true;
    this.violationCount += 1;
    this.persist();

    return this.processViolation('Microphone');
  }

  /**
   * Records a sustained face presence violation during an active interview
   * (e.g. no face detected or multiple faces for longer than the grace period).
   *
   * Deduplication guarantee:
   * A continuous violation episode is initially counted once. If the candidate remains
   * continuously absent, subsequent violations can be recorded after the defined cooldown
   * using options.allowSubsequent.
   */
  recordSustainedFaceViolation(
    type: 'NO_FACE' | 'MULTIPLE_FACES',
    options: { allowSubsequent?: boolean } = {}
  ): ViolationResult {
    if (this.isTerminated) {
      return { isNewViolation: false, violationCount: this.violationCount, isTerminated: true, warningMessage: '' };
    }

    if (!this.cameraArmed) {
      return { isNewViolation: false, violationCount: this.violationCount, isTerminated: false, warningMessage: '' };
    }

    const now = Date.now();

    // If already reported for this continuous violation episode:
    if (this.isFaceViolationReported) {
      const elapsed = now - this.lastFaceViolationTimestamp;
      if (!options.allowSubsequent || elapsed < this.faceAbsenceCooldownMs) {
        return { isNewViolation: false, violationCount: this.violationCount, isTerminated: false, warningMessage: '' };
      }
    }

    this.isFaceViolationReported = true;
    this.lastFaceViolationTimestamp = now;
    this.violationCount += 1;
    this.persist();

    const specificWarning =
      type === 'NO_FACE'
        ? `Proctoring warning ${this.violationCount}/4: No face detected. Please ensure your face is clearly visible.`
        : `Proctoring warning ${this.violationCount}/4: Multiple faces detected. Only the candidate may be visible.`;

    return this.processViolation('FacePresence', specificWarning);
  }

  /**
   * Called when exactly one candidate face is confirmed back in view.
   * Clears the active continuous violation lock, enabling a new violation to be recorded
   * only if a NEW sustained non-compliance occurs later.
   * Does NOT reset the historical violation count.
   */
  recoverFacePresence(): void {
    if (this.isFaceViolationReported || this.lastFaceViolationTimestamp !== 0) {
      this.isFaceViolationReported = false;
      this.lastFaceViolationTimestamp = 0;
      this.persist();
    }
  }

  /**
   * Inspects hardware state changes, ensuring unexpected disconnections, hardware errors,
   * or temporary pauses are NOT falsely attributed as candidate deliberate actions.
   */
  handleHardwareEvent(eventType: 'disconnected' | 'permission_denied' | 'error' | 'vad_pause' | 'tab_switch'): void {
    // Deliberately no-op: unexpected disconnects, hardware errors, IRA pauses, and tab switches
    // must NEVER count as intentional device disabling.
    void eventType;
  }

  private processViolation(device: 'Camera' | 'Microphone' | 'FacePresence', customWarning?: string): ViolationResult {
    void device;
    const count = this.violationCount;

    if (count >= this.maxViolations) {
      this.isTerminated = true;
      this.persist();
      const warningMessage =
        customWarning ||
        'Interview terminated: Camera or microphone was intentionally disabled more than three times.';
      this.onViolation?.(count, warningMessage);
      this.onTerminated?.('PROCTORING_LIMIT_EXCEEDED');
      return { isNewViolation: true, violationCount: count, isTerminated: true, warningMessage };
    }

    let warningMessage = customWarning || '';
    if (!warningMessage) {
      if (count === 1) {
        warningMessage =
          'Proctoring warning 1/4: Camera or microphone intentionally disabled. Please keep your devices active.';
      } else if (count === 2) {
        warningMessage = 'Proctoring warning 2/4: Another device violation has been recorded.';
      } else if (count === 3) {
        warningMessage =
          'Proctoring warning 3/4: Final warning. One more intentional disable action will terminate the interview.';
      }
    }

    this.onViolation?.(count, warningMessage);
    return { isNewViolation: true, violationCount: count, isTerminated: false, warningMessage };
  }

  private persist(): void {
    if (!this.persistState || !this.sessionId || typeof sessionStorage === 'undefined') return;
    try {
      sessionStorage.setItem(
        'ascend_proctoring_state_' + this.sessionId,
        JSON.stringify({
          violationCount: this.violationCount,
          acknowledgedViolationIndex: this.acknowledgedViolationIndex,
          cameraArmed: this.cameraArmed,
          isCameraDisabledReported: this.isCameraDisabledReported,
          isMicDisabledReported: this.isMicDisabledReported,
          isFaceViolationReported: this.isFaceViolationReported,
          isTerminated: this.isTerminated,
        })
      );
    } catch {
      // Safe to ignore storage quota/security errors
    }
  }

  private rehydrateFromStorage(): void {
    if (!this.persistState || !this.sessionId || typeof sessionStorage === 'undefined') return;
    try {
      const saved = sessionStorage.getItem('ascend_proctoring_state_' + this.sessionId);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (typeof parsed.violationCount === 'number') {
          this.violationCount = parsed.violationCount;
        }
        if (typeof parsed.acknowledgedViolationIndex === 'number') {
          this.acknowledgedViolationIndex = parsed.acknowledgedViolationIndex;
        }
        if (typeof parsed.cameraArmed === 'boolean') {
          this.cameraArmed = parsed.cameraArmed;
        }
        if (typeof parsed.isCameraDisabledReported === 'boolean') {
          this.isCameraDisabledReported = parsed.isCameraDisabledReported;
        }
        if (typeof parsed.isMicDisabledReported === 'boolean') {
          this.isMicDisabledReported = parsed.isMicDisabledReported;
        }
        if (typeof parsed.isFaceViolationReported === 'boolean') {
          this.isFaceViolationReported = parsed.isFaceViolationReported;
        }
        if (typeof parsed.isTerminated === 'boolean') {
          this.isTerminated = parsed.isTerminated;
        }
      }
    } catch {
      // Safe ignore storage errors
    }
  }

  reset(): void {
    this.violationCount = 0;
    this.acknowledgedViolationIndex = 0;
    this.cameraArmed = false;
    this.isCameraDisabledReported = false;
    this.isMicDisabledReported = false;
    this.isFaceViolationReported = false;
    this.lastFaceViolationTimestamp = 0;
    this.lastCameraDisableTime = 0;
    this.lastMicDisableTime = 0;
    this.isTerminated = false;
    if (this.sessionId && typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.removeItem('ascend_proctoring_state_' + this.sessionId);
      } catch {
        // Safe ignore
      }
    }
  }
}
