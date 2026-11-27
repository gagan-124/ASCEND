const metaEnv = typeof import.meta !== 'undefined' ? (import.meta as unknown as { env?: Record<string, string | boolean> }).env : undefined;
const isDev = Boolean(metaEnv?.DEV || (typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production'));

export const env = {
  NODE_ENV: (metaEnv?.MODE as string) || (typeof process !== 'undefined' ? process.env?.NODE_ENV : undefined) || 'development',
  IS_DEV: isDev,
  IS_PROD: Boolean(metaEnv?.PROD || (typeof process !== 'undefined' && process.env?.NODE_ENV === 'production')),
  API_BASE_URL: (metaEnv?.VITE_API_BASE_URL as string) || (isDev ? 'http://localhost:8000/api/v1' : ''),
  REALTIME_WS_URL: (metaEnv?.VITE_REALTIME_WS_URL as string) || (isDev ? 'ws://localhost:8000/ws' : ''),
  SUPABASE_URL: (metaEnv?.VITE_SUPABASE_URL as string) || 'https://smartljzaenpqizvvmkf.supabase.co',
  SUPABASE_ANON_KEY: (metaEnv?.VITE_SUPABASE_ANON_KEY as string) || 'sb_publishable_64O2DaVrcTSyNzcse_glUA_io-CvImn',
} as const;

