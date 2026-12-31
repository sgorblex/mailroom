# CI/CD and release engineering

## Repository layout and versioning model

One repository, one **SemVer** line for backend and web together. **Release Please** (simple
release type, `release-please-config.json`) owns `version.txt`, `CHANGELOG.md`, and the copies in
`backend/pyproject.toml`, `backend/uv.lock` and `web/package.json` (`extra-files`);
`mise run check-version-sync` asserts they agree. The first release is 0.1.0 (`initial-version`);
pre-1.0, a `feat` bumps the minor.

**mailroom-core** (`backend/core`) has no release of its own: its changes ship in the app's
releases, like any backend change, and its `version` stays at 0.1.3, its last PyPI release. It
came from mailroom-mcp with its history, through one pull request merged with a **merge commit**
(merge commits are otherwise disabled); that PR's body carries a `BEGIN_COMMIT_OVERRIDE` block, so
Release Please reads all of its commits as one hidden `build:` entry.

[`release-please.yml`](../../.github/workflows/release-please.yml) runs on every push to `main`
and keeps a release PR open. Merging it tags `vX.Y.Z`, and the tag starts the release pipeline
(*Release and deploy* below). The workflow signs in with **`RELEASE_PLEASE_TOKEN`** (a fine-grained
PAT with contents and pull requests read/write on this repository) rather than `GITHUB_TOKEN`,
because GitHub starts no further workflows or webhooks for a tag pushed with `GITHUB_TOKEN`, and
the tag must reach Woodpecker.

## Git workflow and commit conventions

- **GitHub's stacked pull requests** carry the work, one PR per branch, each based on the branch
  below. The CLI extension **`gh stack`** (`gh extension install github/gh-stack`) manages the
  branches: **`gh stack init <type>/<short_name>`** starts a stack on `main`,
  **`gh stack add <type>/<short_name>`** adds a branch on its top, and after amending a lower
  branch **`gh stack rebase --upstack --no-trunk`** carries those above. Check the current stack
  (**`gh stack view --short`**) before adding branches. Stacks are linear: independent work starts
  another one.
- **Several remotes**: outside an interactive terminal, the commands that fetch or push stop with
  "multiple remotes configured". Pass `--remote <name>`, or set `remote.pushDefault` in the clone.
- **When `main` moved**: `gh stack rebase` fetches it, fast-forwards the local `main` and rebases
  the whole stack.
- **Publishing**, only when the user asks: `gh stack submit` opens an editor; an agent runs
  `gh stack submit --auto --open` (without `--open`, new PRs are drafts), then sets each PR's title
  and description with `gh pr edit`. By itself it titles a branch of several commits after the
  branch, and ends the description with a footer. PRs opened another way are joined with
  `gh stack link <PR> <PR>…`, bottom first; it refuses one with auto-merge on.
- **Merging**, only when the user asks: `gh stack merge <PR> --squash --yes` merges that PR and all
  those below it, all or none, one squash commit each.
- **Branch naming — `<type>/<short_name>`**: one slash; `<type>` is the Conventional Commits type
  the branch squashes to (`feat`, `fix`, `chore`, `docs`, `refactor`, `perf`, `test`, `ci`,
  `build`, `revert`, `style`); `<short_name>` is lowercase `snake_case`, two to four words. No scope
  segment — scope belongs in the commit title (`feat(web):`). Tool-generated branches
  (`release-please--…`, `renovate/…`, agent `worktree-…`) are reserved.
- **Conventional Commits** on every commit. The squash commit keeps only the PR's title and
  description, and those are what Release Please reads.
- **Breaking changes**, including anything an operator must do before updating: put **`!`** in the
  PR title (`feat(mail)!: …`) and a **`BREAKING CHANGE: …`** footer in the PR description, saying
  what to do. The footer is one plain paragraph of its own, not bold and not in a list, placed
  after the rest of the description and before the attribution line. It becomes the changelog's
  warning; with `!` alone the warning only repeats the title, and any other wording, such as "When
  upgrading:", gives none.
- **Calls in a PR description**: a line that starts like a call, `name(`, and doesn't close the
  bracket on that line makes Release Please skip the whole PR, with no error. Calls with nested
  brackets do too, and so do code blocks. GitHub wraps the description at about 72 columns, so a
  call in the middle of a line can end up at the start of one. Write `name()` without arguments,
  and indent such lines in code blocks.
- **Linear `main`**: squash merges, one commit per PR. A branch ships as one unit, so fix an
  earlier commit of an unmerged branch at the source (`git commit --amend`) rather than reverting it
  later.
- **Agents never run remote-mutating commands** (push, submit, PR create/merge/comment, remote repo
  creation, image push, deploy) unless the user asks for that action in the current request — see
  [`../../AGENTS.md`](../../AGENTS.md).
- A stacked PR that cannot pass yet: label it **`ci:pause`** (Woodpecker withholds its runs).

## Continuous integration (required quality gates)

Woodpecker, one file per pipeline, path filters on the **steps** (so every pipeline always
reports) and for pull requests only, Release Please branches skipped by `evaluate`. How to work on
them: [`.agents/skills/woodpecker/SKILL.md`](../../.agents/skills/woodpecker/SKILL.md).

| Pipeline | Runs | Local equivalent |
| --- | --- | --- |
| [`backend.yaml`](../../.woodpecker/backend.yaml) | `ruff check`, `ruff format --check`, `mypy` with its cache kept between runs | `mise run check-backend` |
| [`backend-tests.yaml`](../../.woodpecker/backend-tests.yaml) | pytest against a detached Postgres step, the app's and mailroom-core's mail tests also against detached Dovecot and Mailpit steps, then the migration round trip | `mise run test-backend-mail`, `mise run check-migrations` |
| [`web.yaml`](../../.woodpecker/web.yaml) | ESLint (uncached: a cached file misses a type error that comes from another one), i18n parity, production build | `mise run check-web` |
| [`web-tests.yaml`](../../.woodpecker/web-tests.yaml) | Vitest | `mise run test-web` |
| [`scripts.yaml`](../../.woodpecker/scripts.yaml) | `node --test` over `scripts/lib`; version sync (also on Release Please PRs) | `mise run check-scripts`, `mise run check-version-sync` |

The two test pipelines and `web.yaml` run only on the fast agent (`labels: pool: fast`, `linux/amd64`),
since the other one is the production host, which takes two to three times as long over them. The rest
runs on whichever is free. So CI tests on amd64 what production runs on arm64: a developer's own runs
on that host are what covers it.

**The `main` ruleset does not require branches to be up to date**, so merging one PR does not rerun
CI on the others. Two PRs that pass apart but break together show up only in the pipelines on
`main`. There a newer push cancels the previous one's run, so each push runs every check, whatever
it changed.

## Release and deploy

[`release.yaml`](../../.woodpecker/release.yaml) runs on a `v*` tag, on the production host's
agent (`linux/arm64`), and only there. **prepare** (`scripts/release-prepare.sh`) checks the tag
against `version.txt` (a mismatch fails the release) and writes the image tag and build arguments
for the next steps. **build-api** and **build-web** build both images without pushing, and only then
do **push-api** and **push-web** push `mailroom-{api,web}:<version>`, so a failed build pushes
nothing. No `:latest`: the host pins versions. The builds run in `plugin-docker-buildx`, which the
Woodpecker server lets run privileged (`WOODPECKER_PLUGINS_PRIVILEGED`, by name, so any
version: the pin is bumped here alone), so the repository needs no trust; BuildKit's cache is kept
in the registry as `mailroom-{api,web}:buildcache`, which the push steps hit. Each image carries the
`org.opencontainers.image.version`, `.revision` (the full commit SHA), `.created` and `.source`
labels. A manual run of the pipeline builds both images without pushing, to test it.

**Nothing deploys from CI.** The host's config repository (oci-server-conf) pins both images as
`<version>@sha256:…`. After a release, Renovate opens a "Mailroom" PR there, and merging it
deploys: the host dumps the `mailroom` database to its backups, restarts the pod, and checks the
API's health, that `/api/v1/version` reports the new version, and that both images carry the same
`org.opencontainers.image.version`. So a release is: merge the Release Please PR (which tags it),
then merge the Renovate PR. The host side is documented in oci-server-conf
(`docs/services/Mailroom.md`).

Before merging the Release Please PR, check that it lists the last merged PR: the run that updates
it may still be waiting, and Release Please never adds a missed entry to a later release.

**One-time setup:** these secrets, limited to tag and manual events: `mailroom_app_registry_user`
and `mailroom_app_registry_password`. The registry host, `reg.aclerici.me`, is written in the
pipeline: plugin settings can't combine a secret with other text.

**Rolling back** is reverting that Renovate PR, which deploys the previous images. If the bad
release migrated the database (the API migrates at startup), restore the dump taken just before it
too, from `/srv/backups`:

1. Stop the pod (`systemctl stop mailroom-pod.service`).
2. Restore the dump into a fresh database: `dropdb mailroom`, `createdb -O mailroom mailroom`, then
   `pg_restore -d mailroom <dump>` (or `pg_restore --clean --create -d postgres <dump>`). Not
   `pg_restore --clean` into the existing database: it drops only what the dump holds, so whatever
   the bad release's migrations created survives while `alembic_version` goes back, and the next
   upgrade fails on "already exists".
3. Revert the Renovate PR, which starts the pod on the previous images.

### Public images

[`images.yml`](../../.github/workflows/images.yml) publishes the same two images for whoever hosts
Mailroom themselves: `ghcr.io/sgorblex/mailroom-{api,web}:<version>`, for `linux/amd64` and
`linux/arm64`. It is a **GitHub Actions** workflow because GitHub's own runners cover both
architectures and its job token is all the registry asks for: there is no credential to keep. The
project's own server does not use these images, and neither pipeline waits for the other.

- **Only a `v*` tag publishes.** A pull request that touches a Containerfile or the workflow, and a
  manual run, build both images for both architectures and push nothing.
- Each architecture builds on a runner of its own and pushes without a tag; the version's tag is
  written once all four builds are in, so a failed one leaves no half release to pull.
- As in the private registry there is no `:latest`, so that an update, which migrates the
  database, is always asked for. Versions released before this workflow have no public image.
- The images hold the app, its dependencies and the version, commit and branch they were built
  from: no secret is given to the build, and `.dockerignore` keeps `.env` files out of it.

**One-time setup:** after the first release that publishes, each package's visibility must be
*Public* (package page › *Package settings* › *Danger Zone*) for others to pull it. GitHub does not
let a public package go back to private.

### Staging

One staging instance, `https://mailroom.staging.aclerici.me`, runs whatever Gitea's `staging`
branch points to: `git push -f ag <commit>:staging` deploys it, and pushing an older commit goes
back. It is a test instance with its own empty database, secrets key, sign-in client and test
mailboxes, never production's data. Its API answers `deploy_env: staging`, which the web app shows
as a banner over every page, kept at the top of the window as the page scrolls, with the
version and short commit it runs, and in the tab's title and icon; installed, it is *Mailroom staging*, its icon banded in the banner's amber
([NFR — *Staging installs as Mailroom staging*](nonfunctional-requirements.md)). On every
instance the foot of the settings names the version and commit too, and both places say when the
page open is an older build than the server's, with a reload.

On that push the host looks for `mailroom-{api,web}:git-<sha7>` in the registry, labelled with the
commit's full sha (`org.opencontainers.image.revision`). Missing, it starts a manual run of
[`build-sha.yaml`](../../.woodpecker/build-sha.yaml) on Gitea's copy of the repository with
`MAILROOM_SHA` set: the run fetches that commit into `target/`, has
[`build-sha.sh`](../../scripts/build-sha.sh) (this checkout's, so older commits build alike) write
its tag and build arguments, and pushes both images under staging's own registry user. It deploys
nothing; the host then restarts staging's pod on them and checks it. The host reads
`build-sha.yaml` from Gitea's `main`, the only pipeline file that repository runs. A release candidate is tried by pushing `main` there before the
release PR is merged; release tags never deploy to staging.

## Repository automation

**Every PR has an assignee:** [`assignee.yml`](../../.github/workflows/assignee.yml) assigns the
author when a PR opens. It is a **GitHub Actions** workflow, not a Woodpecker pipeline, because it
only edits PR metadata, without a checkout. It runs on `pull_request`, since GitHub refuses
`pull_request_target` on public repositories by default, so a PR from a fork, whose token is
read-only, is left for the maintainer to assign. It is **not a required check**, and it skips
Release Please branches.

## Dependency updates

Renovate (`renovate.json`): dashboard approval, a 7-day soak matching
`web/pnpm-workspace.yaml`'s `minimumReleaseAge`, digest-pinned images and GitHub Actions, and one
group per tool across its pin sites; non-major updates share a few larger groups. It rebases a PR
only on conflicts.

## Container images

[`../deploy.md`](../deploy.md).
