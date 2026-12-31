---
name: start-work
description: Use at the very start of a new task in this repository — before the first edit — to land in the right checkout on a correctly named branch tracked by `gh stack`. Covers choosing between the shared main checkout and a worktree, opening the first branch from a fresh agent worktree, rescuing commits already made there, disposing of the scratch branch, and how much of a stack to name up front.
---

# Start work (branch and checkout setup)

Run this **before the first edit**, not after. Getting the branch right afterwards means rewriting history you have already built on.

## 1. Where am I

```bash
pwd                    # under .claude/worktrees/ ?
git branch --show-current
```

- **Inside `.claude/worktrees/<something>`** — the harness placed you there; that worktree is yours. Continue below. Do **not** `git worktree remove` it when you finish, only once its pull request is merged ([`AGENTS.md`](../../../AGENTS.md) — *Git worktrees*), and do not `cd` out to the main checkout.
- **In the shared main checkout** — feature-sized work belongs in its own worktree, and so does any work while another session uses this checkout: create one with `git worktree add .claude/worktrees/<short_name>`, no need to ask. A small self-contained edit can stay where it is; that is the exception, not the default.

## 2. Pick the parent

```bash
gh stack view --short    # the stack this branch is in, if any
git branch -vv           # the other branches
```

Read them before creating anything, so the new branch stacks where you intend and you do not orphan, clobber, or silently rebase someone else's branches. The parent is `main` for independent work, or the top of the stack this builds on: stacks are linear, and `gh stack add` refuses to branch from lower down.

## 3. Open the branch

For independent work, from any branch, the harness's **`worktree-…`** one included:

```bash
gh stack init <type>/<short_name>    # starts from local main, not from HEAD
gh stack rebase                      # fetches main and moves the branch onto it
```

Local `main` is often behind, hence the second command; it also fast-forwards `main`. With several remotes it needs `--remote <name>`.

On a stack, from its top branch: `gh stack add <type>/<short_name>`.

Work **already committed** on the scratch branch would stay behind, so carry it: `git switch -c <type>/<short_name>`, then the same `gh stack init <type>/<short_name>`, which adopts an existing branch with its commits.

**`<type>/<short_name>`** — one slash, lowercase `snake_case`, two to four words, `<type>` being the Conventional Commit type the branch will squash to, no scope segment (`feat/available_mentors`, `fix/flag_scope_crash`). Full rules: [`ci-cd.md`](../../../docs/requirements/ci-cd.md) — *Git workflow and commit conventions*.

## 4. Dispose of the scratch branch

```bash
git branch -d worktree-…
```

Self-guarding: it refuses while the branch still holds commits of its own, and while any live worktree has it checked out. If it refuses, look — something is on it that you moved away from.

## 5. Name the stack you can see

If the work has an agreed plan, create and name the branches that plan calls for now, so each one is opened with its purpose already decided rather than carved out afterwards. **Adding branches later, as the work reveals them, is expected** — a stack that grew is not a planning failure. The shape gets judged at review time, against what the change turned out to be: see [`review-stack`](../review-stack/SKILL.md) — *Granularity*.

## Never

**No `git push`, `gh stack submit`/`push`/`sync`/`merge`/`link`/`unstack`, `gh pr create`, merge, or PR comment** — creating and tracking branches is local work; publishing them is not. Only the user's explicit request in that same turn changes that; see [`AGENTS.md`](../../../AGENTS.md) — *Before you implement*.
