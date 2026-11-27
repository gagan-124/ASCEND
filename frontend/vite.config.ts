import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'ascend-tts-middleware',
      configureServer(server) {
        server.middlewares.use('/api/tts', async (req, res) => {
          try {
            const urlObj = new URL(req.url || '', `http://${req.headers.host}`);
            const text = urlObj.searchParams.get('text') || urlObj.searchParams.get('q') || '';
            const model = urlObj.searchParams.get('model') || 'aura-orpheus-en';

            if (!text.trim()) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: 'Text query parameter is required' }));
              return;
            }

            const deepgramApiKey = process.env.DEEPGRAM_API_KEY;
            if (!deepgramApiKey) {
              res.statusCode = 503;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify({
                  error: 'DEEPGRAM_NOT_CONFIGURED',
                  message: 'Local DEEPGRAM_API_KEY not configured. Falling back to Supabase Edge Function.',
                })
              );
              return;
            }

            const dgRes = await fetch(
              `https://api.deepgram.com/v1/speak?model=${encodeURIComponent(model)}&encoding=mp3`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Token ${deepgramApiKey}`,
                  'Content-Type': 'text/plain',
                },
                body: text.trim(),
                signal: AbortSignal.timeout(10000),
              }
            );

            if (!dgRes.ok) {
              res.statusCode = dgRes.status;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: 'Deepgram synthesis failed', status: dgRes.status }));
              return;
            }

            const arrayBuffer = await dgRes.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);

            res.statusCode = 200;
            res.setHeader('Content-Type', 'audio/mpeg');
            res.setHeader('Content-Length', buffer.length.toString());
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Cache-Control', 'public, max-age=3600');
            res.end(buffer);
          } catch (err: unknown) {
            const errMsg = err instanceof Error ? err.message : 'Internal TTS server error';
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: errMsg }));
          }
        });
      },
    },
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
    dedupe: ['react', 'react-dom', 'three', '@react-three/fiber', '@react-three/drei'],
  },
  optimizeDeps: {
    include: ['three', '@react-three/fiber', '@react-three/drei', '@mediapipe/tasks-vision'],
  },
  server: {
    port: 3000,
    open: false,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-three': ['three', '@react-three/fiber', '@react-three/drei'],
          'vendor-vision': ['@mediapipe/tasks-vision'],
          'vendor-spline': ['@splinetool/react-spline', '@splinetool/runtime'],
          'vendor-recharts': ['recharts'],
          'vendor-motion': ['framer-motion', 'gsap'],
          'vendor-icons': ['lucide-react'],
        },
      },
    },
  },
});

