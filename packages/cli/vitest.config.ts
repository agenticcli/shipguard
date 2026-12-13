import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Fail-closed: no test may send telemetry to production analytics.
    setupFiles: ['./tests/setup/no-ci-env.ts', './tests/setup/no-telemetry.ts'],
    // Builds each CLI variant once per run for the files that call buildVariant (tests/helpers/sg-builds.ts).
    globalSetup: ['./tests/setup/global-builds.ts'],
    // Slow lane (tests/slow/**) is excluded from the fast default suite and run explicitly by
    // `pnpm test:slow` and scripts/release-gate.sh (G8), which pass VITEST_SLOW=1.
    exclude: process.env.VITEST_SLOW ? configDefaults.exclude : [...configDefaults.exclude, 'tests/slow/**'],
  },
})
