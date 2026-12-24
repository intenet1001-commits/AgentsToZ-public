// 긴 세션 성능 하네스 전용 빌드(scripts/perf/workroom-long-session.mjs가 부른다). 앱과 같은 React·Tailwind 설정의
// **프로덕션** 번들이다 — 개발 서버의 React는 느려서 숫자가 실제와 다르다. 함수 이름을 남기려고 압축만 끈다
// (CPU 프로필에서 병목을 이름으로 읽기 위해서다).
import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from 'tailwindcss';
import {resolve} from 'node:path';

const repo = resolve(import.meta.dirname, '..', '..', '..');
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react()],
  css: {postcss: {plugins: [tailwindcss({config: resolve(repo, 'tailwind.config.js')})]}},
  logLevel: 'error',
  build: {emptyOutDir: true, minify: false, sourcemap: false, chunkSizeWarningLimit: 100_000},
});
