# Mailroom

A self-hosted mail app for a few separate users: a web mail client (read, triage, compose, over a local index
with live updates; installable on a phone, where it also works offline), a web UI for filters that
sort mail on the server, its own **MCP server** for assistants such as Claude and ChatGPT, and filter
**suggestions** learned from how each user files mail. Its mail layer and filter engine are mailroom-core, a library in this
repository: [`docs/CONTEXT.md`](docs/CONTEXT.md).

**Status:** in production on its author's server since October 2026, still before 1.0. What it does, area by
area: [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md); what each release changed:
[`CHANGELOG.md`](CHANGELOG.md). **Running it yourself:** [`docs/self-hosting.md`](docs/self-hosting.md).

## Stack

| Part | What |
| --- | --- |
| `backend/` | Python 3.14+, FastAPI, SQLAlchemy 2 + psycopg 3, Alembic (schema `app`), procrastinate worker, uv; mailroom-core (the mail layer and the filter engine, in `backend/core`) |
| `web/` | React 19, Vite, TanStack Router, Tailwind 4 + shadcn, i18next, Zod, Vitest |
| Database | PostgreSQL 18 (`compose.yml` for dev) |
| Images | `mailroom-api`, `mailroom-web` (Podman or Docker; Compose file in `deploy/compose/`, Quadlet sketch in `deploy/quadlet/`), published at `ghcr.io/sgorblex/` with each release |
| CI | Woodpecker (`.woodpecker/`), GitHub Actions for the public images, Release Please, Renovate |

[`AGENTS.md`](AGENTS.md) is the working guide: conventions, layout and tooling.

## Development

[mise](https://mise.jdx.dev) pins every tool and runs every task. From the repository root:

```bash
mise trust && mise install
mise run setup        # uv sync + pnpm install
mise run dev          # Postgres + API + worker + Vite; Ctrl+C stops them all
```

To sign in, create the first user once the database is up (`mise run migrate` if the API has not
run yet): `mise run create-user <name> --admin`. That admin adds the rest in the app's *Admin ›
Users*. For mail to try things on, `mise run dev-mail`, then `mise run seed-dev-mail <name>` gives
that user the dev Dovecot's accounts `dev` and `team` with sample mail, HTML mail among it. To
try SSO, run `mise run dev-idp` and put `MAILROOM_PUBLIC_URL=http://127.0.0.1:5180` and the
`MAILROOM_OIDC_*` lines it prints in `.env` (see `.env.example`); open the app at that same
origin. With `MAILROOM_PUBLIC_URL` set, the MCP server answers at `http://127.0.0.1:5180/mcp`
([`docs/deploy.md`](docs/deploy.md) — *MCP server and OAuth*).

Then open <http://127.0.0.1:5180>. Ports are fixed so other local dev stacks can run alongside:

| Service | Address |
| --- | --- |
| Web (Vite) | `127.0.0.1:5180` (proxies `/api`, `/mcp`, `/oauth/`, `/.well-known/oauth-`, `/.well-known/openid-configuration`) |
| API | `127.0.0.1:8100` (`/docs` for OpenAPI) |
| Postgres | `127.0.0.1:5434`, user/password/db `mailroom`, tests in `mailroom_test` |
| Dev Dovecot | IMAPS `127.0.0.1:33993` (`mise run dev-mail`) |
| Dev Mailpit | SMTPS `127.0.0.1:33025`, UI <http://localhost:8026> |
| Dev OIDC provider | `http://127.0.0.1:8190` (`mise run dev-idp`) |

Defaults live in `mise.toml`'s `[env]`. To change one, set it in a gitignored `mise.local.toml` under `[env]`; a root `.env` only adds variables `mise.toml` does not set (see `.env.example`).

| Task | Does |
| --- | --- |
| `setup` | Install Python and Node dependencies |
| `dev` | `dev-db` + `dev-api` + `dev-worker` + `dev-web` together |
| `dev-db` / `dev-db-down` | Start (foreground) / stop the dev Postgres; data stays |
| `dev-api` / `dev-web` | API with reload (migrates at startup) / Vite |
| `dev-worker` | procrastinate worker (waits for the API's migrations; restart it after a change; exits with neither `mail` nor `filters` in `MAILROOM_FEATURES`) |
| `dev-mail` / `dev-mail-down` / `dev-mail-reset` | Dev Dovecot + Mailpit with a local CA (`dev/.state/`) |
| `migrate` / `reset-db` | Schema `core`, then Alembic upgrade head / drop, recreate and migrate the dev database |
| `create-user` | Create a user in `DATABASE_URL` (`<name> [--admin]`; the password is prompted for) |
| `dev-idp` | A fake OpenID Connect provider for trying SSO: approves everyone at once (`--username`, `--subject`; `/mint` for an access token, `alg=` RS256, PS256, ES256, EdDSA or HS256) |
| `seed-dev-mail` | Give a user the dev Dovecot accounts `dev` and `team`, sample mail in each empty INBOX and the HTML samples in any INBOX without them (`<name>`) |
| `check-backend` / `check-web-types` / `check-web` | Ruff + mypy / tsc / ESLint + i18n + build |
| `check-migrations` | Upgrade → downgrade base → upgrade on a scratch database |
| `check-version-sync` / `check-scripts` | Release Please version copies / `node --test scripts/lib` |
| `check-all` | Every check (needs the dev database for `check-migrations`) |
| `test-backend` / `test-web` / `test-all` | pytest, the app's then mailroom-core's, the mail tests skipped (needs `dev-db`) / Vitest / `test-backend-mail` and `test-web` |
| `test-backend-mail` | The whole pytest, as CI runs it: `test-backend` with throwaway Dovecot and Mailpits |
| `test-web-node` | Vitest for the DOM-free test files only |
| `test-core` / `test-core-mail` | mailroom-core's pytest alone, from `backend/core` / the same with throwaway Dovecot and Mailpits |
| `test-backend-changed` / `test-web-changed` | Only the tests a change affects: `test-backend-mail`'s, since the task's last run (the first one is whole; not for migrations, models or the app's setup) / the web test files that import what the branch changes |
| `fix` | Ruff and ESLint auto-fix, then mypy |
| `build-containers` | Build `mailroom-api` and `mailroom-web` (`-- staging` for staging tags) |
| `browser-check` | Report the browser chrome-devtools-mcp would drive |
| `web-icons` | Render the web app's PNG icons, production's and staging's, from their SVGs (needs `rsvg-convert`) |
| `clean` | Remove venv, caches, `node_modules`, `dist` |

## Documentation

[`docs/README.md`](docs/README.md) — what to read, in which order.

## License

[GPL v3](https://www.gnu.org/licenses/gpl-3.0.en.html) or later, like the rest of the Mailroom family. See [`LICENSE`](LICENSE).
