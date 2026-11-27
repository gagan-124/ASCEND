export * from './types.ts';
export * from './config.ts';
export * from './deepgramAuraProvider.ts';
export * from './deepgramFluxProvider.ts';

import { resolveTTSConfig } from './config.ts';
import { DeepgramAuraTTSProvider, type DeepgramAuraOptions } from './deepgramAuraProvider.ts';
import { DeepgramFluxTTSProvider } from './deepgramFluxProvider.ts';
import type { ITTSProvider, TTSProviderConfig } from './types.ts';

/**
 * Factory function that instantiates the configured TTS provider.
 * Keeps Aura-2 as the default unless Flux is explicitly configured.
 */
export function createConfiguredTTSProvider(
  configOverride?: Partial<TTSProviderConfig>,
  providerOptions?: Partial<DeepgramAuraOptions>
): ITTSProvider {
  const baseConfig = resolveTTSConfig();
  const config = { ...baseConfig, ...configOverride };

  if (config.provider === 'flux') {
    return new DeepgramFluxTTSProvider({
      model: config.fluxModel,
      sampleRate: config.sampleRate,
      maxTextLength: config.maxTextLength,
      invokeEdgeFunction: providerOptions?.invokeEdgeFunction,
    });
  }

  return new DeepgramAuraTTSProvider({
    model: config.auraModel,
    ...providerOptions,
  });
}
