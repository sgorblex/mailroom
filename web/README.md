# Mailroom web

React 19 SPA, built with React Compiler: Vite, TanStack Router, Tailwind 4 + shadcn (`components.json`), i18next (`en`, `it`),
Zod-validated API calls (`src/api/http.ts`). ESLint `strictTypeChecked`, no Prettier.

- **React Compiler** memoises components and hooks at build time (`vite.config.ts`). A component
  it cannot keep correct starts with `'use no memo'`, as `MessageList` does around TanStack
  Virtual's virtualizer. It leaves uncompiled, without a lint error, functions using syntax it
  does not support (`try`/`finally`, say): the providers of the mail screen are among them.
- **Dev:** `mise run dev-web` (or `mise run dev` for db + API + web) serves on
  `http://127.0.0.1:5180` and proxies `/api` to the API on `127.0.0.1:8100`; both ports come from
  mise's `[env]` (`MAILROOM_VITE_PORT`, `MAILROOM_API_PORT`), overridable in a gitignored `mise.local.toml`.
- **Checks:** `mise run check-web-types` (fast), `mise run check-web` (lint, i18n parity, build),
  `mise run test-web`. `mise run fix` keeps an ESLint cache in `.tscache`; `check-web` does not.
- **Tests:** a file named `*.node.test.ts(x)` runs in bare Node; every other test runs in jsdom
  with `src/test/setup.ts`. The files a worker runs share its modules and its page, apart from those
  that mock a module (`vi.mock`, `vi.doMock`) or call `vi.resetModules`, which `vitest.config.ts`
  finds from their source: a test puts back what it changes (globals, timers, module state,
  `<html>`'s attributes).
- **Locales:** `src/locales/<lng>/<namespace>.json`; English is the source, `i18n:check` keeps
  Italian in parity.
- **Image:** `web/Containerfile` builds the SPA and serves it from nginx on 8080, proxying `/api/`
  to the API in the same pod (`nginx-default.conf`, which also sets the CSP).
