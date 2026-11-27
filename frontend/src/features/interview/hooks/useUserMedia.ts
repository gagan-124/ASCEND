import { useState, useCallback, useRef, useEffect } from 'react';

export interface UserMediaState {
  stream: MediaStream | null;
  cameraGranted: boolean;
  micGranted: boolean;
  isMicHardwareMuted: boolean;
  cameraError: string | null;
  micError: string | null;
  isLoading: boolean;
  devices: MediaDeviceInfo[];
  selectedCameraId: string;
  selectedMicId: string;
}

/**
 * Global active interview media stream registry.
 * Guarantees that any stream acquired across hooks can be forcibly stopped
 * on terminal events (navigation back, cancel, unmount, or session termination).
 */
export const activeInterviewStreams = new Set<MediaStream>();

export function stopAllInterviewMediaStreams(): void {
  activeInterviewStreams.forEach((mediaStream) => {
    try {
      mediaStream.getTracks().forEach((track) => {
        try {
          track.onmute = null;
          track.onunmute = null;
          track.stop();
        } catch (e) {
          console.error(`[MEDIA] Error stopping track ${track.id}:`, e);
        }
      });
    } catch {
      // Safe to ignore
    }
  });
  activeInterviewStreams.clear();
}

/**
 * Standard bounded timeout for hardware getUserMedia acquisition.
 * 10000ms accommodates user permission prompts and hardware cold starts
 * while preventing infinite pending states.
 */
export const DEFAULT_MEDIA_TIMEOUT_MS = 10000;

/**
 * Formats a media error into a safe, candidate-actionable message.
 * Strictly prevents leaking sensitive information or raw stack traces.
 */
export function formatMediaError(err: unknown, deviceKind: 'camera' | 'microphone'): string {
  const mediaErr = err as { name?: string; message?: string } | null;
  const errName = mediaErr?.name || '';
  const isCam = deviceKind === 'camera';

  if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
    return isCam
      ? 'Camera permission denied. Please allow camera access in browser permissions.'
      : 'Microphone permission denied. Please allow microphone access in browser permissions.';
  }
  if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
    return isCam
      ? 'No camera device found on this system. Please connect a webcam.'
      : 'No microphone device found on this system. Please connect a microphone.';
  }
  if (errName === 'NotReadableError' || errName === 'TrackStartError') {
    return isCam
      ? 'Camera is currently in use by another application or locked by OS.'
      : 'Microphone is currently in use by another application or locked by OS.';
  }
  if (errName === 'OverconstrainedError') {
    return isCam
      ? 'Camera does not satisfy the requested constraints.'
      : 'Microphone does not satisfy the requested constraints.';
  }
  if (errName === 'SecurityError') {
    return isCam
      ? 'Camera access blocked by browser security policy or insecure context.'
      : 'Microphone access blocked by browser security policy or insecure context.';
  }
  if (errName === 'AbortError') {
    return isCam
      ? 'Camera hardware request timed out or was aborted. Please retry.'
      : 'Microphone hardware request timed out or was aborted. Please retry.';
  }

  return isCam ? 'Could not access camera device.' : 'Could not access microphone device.';
}

/**
 * Bounded wrapper around navigator.mediaDevices.getUserMedia.
 * Enforces an upper time bound to guarantee the request never hangs indefinitely.
 */
export async function executeBoundedGetUserMedia(
  constraints: MediaStreamConstraints,
  timeoutMs: number = DEFAULT_MEDIA_TIMEOUT_MS,
  customMediaDevices?: MediaDevices
): Promise<MediaStream> {
  const devices = customMediaDevices || (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined);
  if (!devices?.getUserMedia) {
    const error = new Error('Media devices API is not supported in this browser.');
    error.name = 'NotFoundError';
    throw error;
  }

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      const err = new Error(`Media device request timed out after ${timeoutMs}ms.`);
      err.name = 'AbortError';
      reject(err);
    }, timeoutMs);
  });

  try {
    const stream = await Promise.race([
      devices.getUserMedia(constraints),
      timeoutPromise,
    ]);
    return stream;
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

export function useUserMedia() {
  const [state, setState] = useState<UserMediaState>({
    stream: null,
    cameraGranted: false,
    micGranted: false,
    isMicHardwareMuted: false,
    cameraError: null,
    micError: null,
    isLoading: false,
    devices: [],
    selectedCameraId: '',
    selectedMicId: '',
  });

  const streamRef = useRef<MediaStream | null>(null);
  const requestIdRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const isCancelledRef = useRef<boolean>(false);

  const stopTrackResources = useCallback(() => {
    const tracksToStop: MediaStreamTrack[] = [];

    if (streamRef.current) {
      activeInterviewStreams.delete(streamRef.current);
      streamRef.current.getTracks().forEach((track) => {
        tracksToStop.push(track);
      });
      streamRef.current = null;
    }

    tracksToStop.forEach((track) => {
      try {
        track.onmute = null;
        track.onunmute = null;
        track.stop();
      } catch (e) {
        console.error(`[MEDIA] Error stopping track ${track.id}:`, e);
      }
    });
  }, []);

  const stopTracks = useCallback(() => {
    isCancelledRef.current = true;
    requestIdRef.current += 1;

    stopTrackResources();

    setState((prev) => {
      if (prev.stream) {
        activeInterviewStreams.delete(prev.stream);
        prev.stream.getTracks().forEach((track) => {
          try {
            track.onmute = null;
            track.onunmute = null;
            track.stop();
          } catch {
            // Safe to ignore if track stop fails
          }
        });
      }
      return {
        ...prev,
        stream: null,
        cameraGranted: false,
        micGranted: false,
        isMicHardwareMuted: false,
        isLoading: false,
      };
    });
  }, [stopTrackResources]);

  const enumerateDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const deviceInfos = await navigator.mediaDevices.enumerateDevices();
      if (!isMountedRef.current) return;
      setState((prev) => ({
        ...prev,
        devices: deviceInfos,
      }));
    } catch {
      // Ignore enumeration failures
    }
  }, []);

  const requestMedia = useCallback(
    async (cameraId?: string, micId?: string, enableVideo: boolean = true) => {
      if (!isMountedRef.current) return;

      // Clean up previous active hardware tracks without clearing React state immediately
      stopTrackResources();
      isCancelledRef.current = false;
      const currentRequestId = ++requestIdRef.current;

      setState((prev) => ({ ...prev, isLoading: true, cameraError: null, micError: null }));

      if (!navigator.mediaDevices?.getUserMedia) {
        if (!isMountedRef.current || currentRequestId !== requestIdRef.current) return;
        setState((prev) => ({
          ...prev,
          isLoading: false,
          cameraError: 'Media devices API is not supported in this browser.',
          micError: 'Media devices API is not supported in this browser.',
        }));
        return;
      }

      const videoConstraints: MediaTrackConstraints = {
        ...(cameraId ? { deviceId: { exact: cameraId } } : {}),
        width: { ideal: 1280 },
        height: { ideal: 720 },
        aspectRatio: { ideal: 16 / 9 },
        facingMode: 'user',
      };
      const audioConstraints: MediaTrackConstraints | boolean = micId
        ? {
            deviceId: { exact: micId },
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          }
        : {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          };

      try {
        let stream: MediaStream | null = null;
        let cameraErr: string | null = null;
        let micErr: string | null = null;

        if (!enableVideo) {
          try {
            stream = await executeBoundedGetUserMedia({ audio: audioConstraints });
          } catch (aErr: unknown) {
            micErr = formatMediaError(aErr, 'microphone');
            throw aErr;
          }
        } else {
        // 1. Attempt combined acquisition first
        try {
          stream = await executeBoundedGetUserMedia({
            video: videoConstraints,
            audio: audioConstraints,
          });
        } catch (firstErr: unknown) {
          const firstMediaErr = firstErr as { name?: string };
          if (firstMediaErr?.name === 'OverconstrainedError') {
            console.warn('[MEDIA] OverconstrainedError on combined constraints. Retrying with basic constraints.');
            try {
              stream = await executeBoundedGetUserMedia({
                video: cameraId ? { deviceId: { exact: cameraId } } : true,
                audio: audioConstraints,
              });
            } catch {
              // Basic fallback failed; proceed to independent acquisition
            }
          }

          // 2. If combined acquisition failed, attempt independent video and audio acquisitions
          if (!stream) {
            let videoTrack: MediaStreamTrack | null = null;
            let audioTrack: MediaStreamTrack | null = null;

            // Video acquisition attempt
            try {
              let vStream: MediaStream;
              try {
                vStream = await executeBoundedGetUserMedia({ video: videoConstraints });
              } catch (vErr: unknown) {
                if ((vErr as { name?: string })?.name === 'OverconstrainedError') {
                  vStream = await executeBoundedGetUserMedia({
                    video: cameraId ? { deviceId: { exact: cameraId } } : true,
                  });
                } else {
                  throw vErr;
                }
              }
              videoTrack = vStream.getVideoTracks()[0] || null;
            } catch (vErr: unknown) {
              cameraErr = formatMediaError(vErr, 'camera');
            }

            // Audio acquisition attempt
            try {
              let aStream: MediaStream;
              try {
                aStream = await executeBoundedGetUserMedia({ audio: audioConstraints });
              } catch (aErr: unknown) {
                if ((aErr as { name?: string })?.name === 'OverconstrainedError') {
                  aStream = await executeBoundedGetUserMedia({
                    audio: micId ? { deviceId: { exact: micId } } : true,
                  });
                } else {
                  throw aErr;
                }
              }
              audioTrack = aStream.getAudioTracks()[0] || null;
            } catch (aErr: unknown) {
              micErr = formatMediaError(aErr, 'microphone');
            }

            const acquiredTracks = [videoTrack, audioTrack].filter(
              (t): t is MediaStreamTrack => Boolean(t && t.readyState === 'live')
            );

            if (acquiredTracks.length > 0) {
              stream = new MediaStream(acquiredTracks);
            } else {
              // Both failed: report respective errors cleanly
              const combinedError = new Error(cameraErr || micErr || 'Could not access media devices.');
              (combinedError as { cameraError?: string; micError?: string }).cameraError = cameraErr || undefined;
              (combinedError as { cameraError?: string; micError?: string }).micError = micErr || undefined;
              throw combinedError;
            }
          }
        }
        }

        // CRITICAL GUARD: Stop tracks immediately if unmounted, cancelled, or superseded during await
        if (!isMountedRef.current || isCancelledRef.current || currentRequestId !== requestIdRef.current) {
          console.warn('[MEDIA] Late getUserMedia resolved after cancellation, unmount, or newer request. Stopping all tracks immediately.');
          if (stream) {
            stream.getTracks().forEach((track) => {
              try {
                track.onmute = null;
                track.onunmute = null;
                track.stop();
              } catch {
                // Safe ignore
              }
            });
          }
          return;
        }

        activeInterviewStreams.add(stream);
        streamRef.current = stream;

        const hasVideo = stream.getVideoTracks().length > 0 && stream.getVideoTracks()[0].readyState === 'live';
        const hasAudio = stream.getAudioTracks().length > 0 && stream.getAudioTracks()[0].readyState === 'live';

        const videoTrack = stream.getVideoTracks()[0];
        const audioTrack = stream.getAudioTracks()[0];

        // Secondary check after zoom constraint promise
        if (!isMountedRef.current || isCancelledRef.current || currentRequestId !== requestIdRef.current) {
          console.warn('[MEDIA] Stream invalidated during post-acquisition configuration. Stopping tracks.');
          activeInterviewStreams.delete(stream);
          stream.getTracks().forEach((track) => {
            try {
              track.onmute = null;
              track.onunmute = null;
              track.stop();
            } catch {
              // Safe ignore
            }
          });
          streamRef.current = null;
          return;
        }

        if (audioTrack) {
          audioTrack.onmute = () => {
            console.log('[MEDIA] Audio track onmute event fired (hardware/system muted)');
            if (isMountedRef.current) {
              setState((prev) => ({ ...prev, isMicHardwareMuted: true }));
            }
          };
          audioTrack.onunmute = () => {
            console.log('[MEDIA] Audio track onunmute event fired (hardware unmuted)');
            if (isMountedRef.current) {
              setState((prev) => ({ ...prev, isMicHardwareMuted: false }));
            }
          };
        }

        setState((prev) => ({
          ...prev,
          stream,
          cameraGranted: hasVideo,
          micGranted: hasAudio,
          isMicHardwareMuted: audioTrack ? audioTrack.muted : false,
          cameraError: hasVideo ? null : (cameraErr || null),
          micError: hasAudio ? null : (micErr || 'No microphone audio track detected.'),
          isLoading: false,
          selectedCameraId: videoTrack?.getSettings()?.deviceId || cameraId || '',
          selectedMicId: audioTrack?.getSettings()?.deviceId || micId || '',
        }));

        await enumerateDevices();
      } catch (err: unknown) {
        if (!isMountedRef.current || currentRequestId !== requestIdRef.current) return;

        const mediaErr = err as { name?: string; message?: string; cameraError?: string; micError?: string } | null;
        console.error('[MEDIA] getUserMedia failed. Error name:', mediaErr?.name, 'message:', mediaErr?.message);
        stopTrackResources();

        const cameraErr = mediaErr?.cameraError || formatMediaError(err, 'camera');
        const micErr = mediaErr?.micError || formatMediaError(err, 'microphone');

        setState((prev) => ({
          ...prev,
          stream: null,
          cameraGranted: false,
          micGranted: false,
          cameraError: cameraErr,
          micError: micErr,
          isLoading: false,
        }));
      }
    },
    [enumerateDevices, stopTrackResources]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      isCancelledRef.current = true;
      requestIdRef.current += 1;
      stopTracks();
    };
  }, [stopTracks]);

  return {
    ...state,
    requestMedia,
    stopTracks,
  };
}
