export type TTSProviderType = 'aura' | 'flux';

export interface ITTSPlaybackHandle {
  stop: () => void;
  finished: Promise<void>;
}

export interface ITTSProvider {
  readonly id: string;
  readonly name: string;
  synthesizeSpeech(
    text: string,
    audioCtx: AudioContext,
    signal?: AbortSignal
  ): Promise<AudioBuffer>;
  streamSpeech?(
    text: string,
    audioCtx: AudioContext,
    analyser: AnalyserNode,
    signal?: AbortSignal,
    onPlaybackStarted?: () => void
  ): Promise<ITTSPlaybackHandle>;
}

export interface TTSProviderConfig {
  provider: TTSProviderType;
  fluxModel: string;
  auraModel: string;
  sampleRate: number;
  maxTextLength: number;
}
