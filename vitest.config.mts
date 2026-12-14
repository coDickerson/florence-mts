import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: { env: { SIM_SPEED: '1' }, environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 20000 },
});
