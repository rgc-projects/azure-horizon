import { defineConfig } from 'vite';
import { rgcGameVitePlugin } from '@rgc/game-kit/vite';
import rgcConfig from './rgc.config';

export default defineConfig({
  base: './',
  plugins: [rgcGameVitePlugin(rgcConfig)],
  server: {
    port: 5173,
    host: true,
  },
  build: {
    target: 'es2022',
  },
});
