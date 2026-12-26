import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { loadConfigFromFile, mergeConfig } from 'vite'
import { configDefaults, defineConfig } from 'vitest/config'

const TEST_GLOB = 'src/**/*.{test,spec}.{ts,tsx}'
/** A test needing neither a DOM nor the shared setup — see the `projects` note below. */
const NODE_TEST_GLOB = 'src/**/*.node.{test,spec}.{ts,tsx}'

/**
 * A module evaluated under a mock keeps it for the files that follow, and one evaluated earlier
 * never sees it, so a file that mocks one (or resets the registry) needs a module graph of its own.
 * Every other file shares its worker's: evaluating the graph again costs more than most files' tests.
 */
const ISOLATED_TEST_FILES = globSync(TEST_GLOB, { cwd: import.meta.dirname }).filter((file) =>
  /\bvi\.(?:mock|doMock|resetModules)\b\s*[<(]/.test(readFileSync(path.join(import.meta.dirname, file), 'utf8')),
)

const NODE_TESTS = {
  environment: 'node',
  // `extends` inherits the root config, setup files included, so emptying this is what
  // buys the saving rather than a detail of tidiness.
  setupFiles: [],
}

const JSDOM_TESTS = {
  environment: 'jsdom',
  setupFiles: ['./src/test/setup.ts'],
  // Suppresses Node's own Web Storage so jsdom's `localStorage` is the one in scope.
  execArgv: ['--no-webstorage'],
}

function isNodeTest(file: string): boolean {
  return path.matchesGlob(file, NODE_TEST_GLOB)
}

function testProject(
  name: string,
  environment: typeof NODE_TESTS | typeof JSDOM_TESTS,
  files: { readonly isolate: boolean; readonly include: string[]; readonly exclude?: string[] },
) {
  return {
    extends: true as const,
    test: {
      ...environment,
      ...files,
      name,
      // Spread rather than replaced: a bare `exclude` drops Vitest's own defaults.
      exclude: [...configDefaults.exclude, ...(files.exclude ?? [])],
    },
  }
}

/** Extends **`vite.config.ts`** so Vitest resolves the same **`@`**, **`loadEnv`**, and plugins Tailwind/ssl as **`pnpm dev`/`build`** (see **`web/README`**). */
export default defineConfig(async () => {
  const loaded = await loadConfigFromFile(
    { command: 'serve', mode: 'test' },
    path.resolve(import.meta.dirname, 'vite.config.ts'),
  )
  if (loaded === null) {
    throw new Error('Failed to load vite.config.ts for Vitest')
  }
  return mergeConfig(loaded.config, {
    test: {
      pool: 'threads',
      // A hang guard, not a measure: an axe run on a whole screen takes seconds of CPU, and a CI
      // agent running other pipelines stretches that several times over (see src/test/setup.ts).
      testTimeout: 60_000,
      coverage: {
        provider: 'v8',
        reporter: ['text', 'lcov'],
      },
      // Standing up jsdom and `src/test/setup.ts` costs more than most test files spend running, so
      // the ones that touch neither say so in their name and get a bare Node environment. Either kind
      // splits again on `ISOLATED_TEST_FILES`. The projects partition the suite, one excluding what
      // another includes, because a file matching none would simply not run.
      projects: [
        testProject('node', NODE_TESTS, {
          isolate: false,
          include: [NODE_TEST_GLOB],
          exclude: ISOLATED_TEST_FILES,
        }),
        testProject('node-isolated', NODE_TESTS, {
          isolate: true,
          include: ISOLATED_TEST_FILES.filter(isNodeTest),
        }),
        testProject('jsdom', JSDOM_TESTS, {
          isolate: false,
          include: [TEST_GLOB],
          exclude: [NODE_TEST_GLOB, ...ISOLATED_TEST_FILES],
        }),
        testProject('jsdom-isolated', JSDOM_TESTS, {
          isolate: true,
          include: ISOLATED_TEST_FILES.filter((file) => !isNodeTest(file)),
        }),
      ],
    },
  })
})
