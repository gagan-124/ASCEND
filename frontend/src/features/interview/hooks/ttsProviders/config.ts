import type { TTSProviderConfig, TTSProviderType } from './types.ts';

export const DEFAULT_FLUX_MODEL = 'flux-haley-en';
export const DEFAULT_AURA_MODEL = 'aura-orpheus-en';
export const AURA_ORPHEUS_MODEL = 'aura-orpheus-en';
export const AURA_ASTERIA_MODEL = 'aura-asteria-en';
export const DEFAULT_SAMPLE_RATE = 24000;
export const MAX_TTS_TEXT_LENGTH = 2000;

function normalizeAuraModel(model: string): string {
  const m = model.trim().toLowerCase();
  if (m === 'orpheus' || m === 'aura-orpheus-en') return AURA_ORPHEUS_MODEL;
  if (m === 'asteria' || m === 'aura-asteria-en') return AURA_ASTERIA_MODEL;
  return model.trim();
}

/**
 * Resolves active TTS configuration with strict default to Aura Orpheus.
 * Precedence:
 * 1. URL search parameter (?tts=flux or ?tts=aura, ?aura_model=..., ?voice=...)
 * 2. LocalStorage setting ('ascend_tts_provider', 'ascend_aura_model')
 * 3. Environment variable (VITE_TTS_PROVIDER, VITE_DEEPGRAM_AURA_MODEL)
 * 4. Default: 'aura' (Aura Orpheus)
 */
export function resolveTTSConfig(): TTSProviderConfig {
  let provider: TTSProviderType = 'aura';
  let fluxModel = DEFAULT_FLUX_MODEL;
  let auraModel = DEFAULT_AURA_MODEL;

  // 1. Environment variable
  if (typeof import.meta !== 'undefined' && import.meta.env) {
    const envProvider = import.meta.env.VITE_TTS_PROVIDER;
    if (envProvider === 'flux' || envProvider === 'aura') {
      provider = envProvider;
    }
    const envFluxModel = import.meta.env.VITE_DEEPGRAM_FLUX_MODEL;
    if (typeof envFluxModel === 'string' && envFluxModel.trim()) {
      fluxModel = envFluxModel.trim();
    }
    const envAuraModel = import.meta.env.VITE_DEEPGRAM_AURA_MODEL;
    if (typeof envAuraModel === 'string' && envAuraModel.trim()) {
      auraModel = normalizeAuraModel(envAuraModel);
    }
  }

  // 2. LocalStorage
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const stored = window.localStorage.getItem('ascend_tts_provider');
      if (stored === 'flux' || stored === 'aura') {
        provider = stored;
      }
      const storedFlux = window.localStorage.getItem('ascend_flux_model');
      if (storedFlux && storedFlux.trim()) {
        fluxModel = storedFlux.trim();
      }
      const storedAura = window.localStorage.getItem('ascend_aura_model');
      if (storedAura && storedAura.trim()) {
        auraModel = normalizeAuraModel(storedAura);
      }
    } catch {
      // Safe ignore storage access errors (private mode)
    }
  }

  // 3. URL search params (highest precedence for rapid evaluation)
  if (typeof window !== 'undefined' && window.location?.search) {
    try {
      const params = new URLSearchParams(window.location.search);
      const urlProvider = params.get('tts')?.toLowerCase();
      if (urlProvider === 'flux' || urlProvider === 'aura') {
        provider = urlProvider;
      }
      const urlFluxModel = params.get('flux_model');
      if (urlFluxModel && urlFluxModel.trim()) {
        fluxModel = urlFluxModel.trim();
      }
      const urlAuraModel = params.get('aura_model');
      if (urlAuraModel && urlAuraModel.trim()) {
        auraModel = normalizeAuraModel(urlAuraModel);
      }
      const urlVoice = params.get('voice');
      if (urlVoice && urlVoice.trim()) {
        const v = urlVoice.trim().toLowerCase();
        if (v === 'orpheus' || v === 'aura-orpheus-en') {
          provider = 'aura';
          auraModel = AURA_ORPHEUS_MODEL;
        } else if (v === 'asteria' || v === 'aura-asteria-en') {
          provider = 'aura';
          auraModel = AURA_ASTERIA_MODEL;
        } else if (v === 'haley' || v === 'flux-haley-en') {
          provider = 'flux';
          fluxModel = DEFAULT_FLUX_MODEL;
        }
      }
    } catch {
      // Safe ignore
    }
  }

  return {
    provider,
    fluxModel,
    auraModel,
    sampleRate: DEFAULT_SAMPLE_RATE,
    maxTextLength: MAX_TTS_TEXT_LENGTH,
  };
}

/**
 * Persists provider selection to localStorage for testing persistence across page reloads.
 */
export function setTestingTTSProvider(provider: TTSProviderType): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem('ascend_tts_provider', provider);
    } catch {
      // Safe ignore
    }
  }
}

/**
 * Persists Aura model selection (e.g. aura-orpheus-en) to localStorage for evaluation.
 */
export function setTestingAuraModel(model: string): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem('ascend_aura_model', model);
    } catch {
      // Safe ignore
    }
  }
}
