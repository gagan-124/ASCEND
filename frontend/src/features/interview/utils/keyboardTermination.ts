/**
 * Keyboard Termination & Escape Key Management
 *
 * Ensures:
 * 1. Escape key is intercepted while inside an active interview room.
 * 2. Opening the End Interview confirmation dialog rather than immediately terminating.
 * 3. Text inputs, textareas, and editable content bypass Escape interception.
 * 4. Duplicate dialogs are prevented when Escape is repeatedly pressed while modal is open.
 * 5. Fullscreen exit and session termination remain distinct, controlled operations.
 * 6. "End Session" bottom control and Escape key share identical confirmation logic.
 */

export const END_INTERVIEW_CONFIRMATION = {
  title: 'End Interview?',
  message:
    'Are you sure you want to end this interview? Your submitted answers will be saved, but your interview cannot be resumed.',
  continueButton: 'Continue Interview',
  confirmButton: 'End Interview',
} as const;

/**
 * Checks whether the event target is an interactive text input or editable container.
 */
export function isEditableElement(target: EventTarget | null): boolean {
  if (!target) return false;

  // Basic object property fallback for simulated environments
  if (typeof (target as HTMLElement).closest !== 'function') {
    if (typeof target === 'object' && 'tagName' in target) {
      const tag = String((target as { tagName: string }).tagName).toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA';
    }
    return false;
  }

  const element = target as HTMLElement;
  const tagName = element.tagName ? element.tagName.toUpperCase() : '';

  if (tagName === 'INPUT' || tagName === 'TEXTAREA') {
    return true;
  }

  if (element.isContentEditable) {
    return true;
  }

  if (element.getAttribute && element.getAttribute('role') === 'textbox') {
    return true;
  }

  // Check closest editable ancestor
  try {
    if (element.closest('input, textarea, [contenteditable="true"], [role="textbox"]')) {
      return true;
    }
  } catch {
    // If closest query fails, fallback to direct element attributes
  }

  return false;
}

/**
 * Determines whether a keyboard event should trigger the End Interview confirmation dialog.
 */
export function shouldInterceptEscape(
  e: { key: string; target?: EventTarget | null },
  options: {
    isRoomActive: boolean;
    isModalOpen: boolean;
  }
): boolean {
  // 1. Only intercept if room is active (device check complete, session running, not terminated)
  if (!options.isRoomActive) {
    return false;
  }

  // 2. Only intercept Escape key ('Escape' standard, 'Esc' legacy)
  if (e.key !== 'Escape' && e.key !== 'Esc') {
    return false;
  }

  // 3. Prevent duplicate dialogs if modal is already open
  if (options.isModalOpen) {
    return false;
  }

  // 4. Do not intercept if candidate is actively editing an input, textarea, or contentEditable element
  if (isEditableElement(e.target ?? null)) {
    return false;
  }

  return true;
}

/**
 * Safely requests browser fullscreen restoration when candidate continues interview.
 */
export async function attemptRestoreFullscreen(): Promise<boolean> {
  if (
    typeof document !== 'undefined' &&
    !document.fullscreenElement &&
    document.documentElement &&
    typeof document.documentElement.requestFullscreen === 'function'
  ) {
    try {
      await document.documentElement.requestFullscreen();
      return true;
    } catch {
      // Browser may reject if not allowed or in headless environment
      return false;
    }
  }
  return false;
}

/**
 * Safely requests browser fullscreen exit when interview is confirmed terminated.
 */
export async function attemptExitFullscreen(): Promise<boolean> {
  if (
    typeof document !== 'undefined' &&
    document.fullscreenElement &&
    typeof document.exitFullscreen === 'function'
  ) {
    try {
      await document.exitFullscreen();
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

