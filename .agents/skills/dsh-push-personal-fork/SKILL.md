---
name: dsh-push-personal-fork
description: Use when committing or pushing deepseek-harness revisions to the personal fork at https://github.com/yuzz920903/deepseek-harness.git, including splitting mixed changes, writing Chinese commit messages, selecting checks, and pushing safely without storing credentials.
---

# Commit and Push to the Personal Fork

Use this workflow when the user asks to commit and push local `deepseek-harness` revisions to `https://github.com/yuzz920903/deepseek-harness.git`.

## Remotes and scope

- Work in the personal fork checkout, not the upstream main checkout.
- Verify that `origin` is `https://github.com/yuzz920903/deepseek-harness.git` and `upstream` is `https://github.com/deepseek-ai/deepseek-harness.git`. Never embed credentials in remote URLs or `.git/config`.
- Never commit runtime data, build output, credentials, or private helper scripts. Before staging, inspect `git status --short` and exclude files such as `.runtime/`, `var/`, `node_modules/`, `lib/`, `.env`, credential files, `dsh-service.sh`, `rebuild-install.sh`, and screenshots or recordings not intended for publication.
- Apply [dsh-public-content-check](../dsh-public-content-check/SKILL.md) before committing user-visible text, examples, fixtures, recordings, or third-party references.

## Split logical revisions

- Separate unrelated changes into separate commits. For example, a composer shortcut revision and an Agent Team feature revision are two commits even when developed together.
- Stage explicit paths (`git add -- path...`). Do not use `git add -A` when unrelated, ignored-by-intent, or untracked local files exist.
- Review the staged scope before committing:

  ```sh
  git diff --cached --stat
  git diff --cached --check
  git status --short
  ```

## Chinese commit messages

Write each commit subject and body in Chinese. Keep a lowercase conventional type prefix when it clarifies the change, and keep one logical revision per commit. For example:

```text
fix: 调整输入框发送与换行快捷键
feat: 新增 Agent Team 角色群预设
```

Describe what changed and why. Do not include credentials, personal information, internal-only paths, or unrelated review history in the message.

## Pre-commit checks

- Follow [dsh-pre-push-checks](../dsh-pre-push-checks/SKILL.md) to select the smallest evidence that covers the outgoing diff.
- Run the owning Vitest files for package behavior. For model-, tool-, UI-, or transcript-visible changes, run the owning keyless snapshot or browser lane.
- Run `pnpm run typecheck` for Remote, mock, or public TypeScript changes, and `pnpm run build:artifacts` followed by `pnpm run build:check` (or `pnpm run build`) when manifests, exports, build configuration, or shipped composition change.
- Re-run affected tests after resolving any upstream sync conflict.
- Confirm `git diff --check` passes and no conflict markers remain:

  ```sh
  rg -n '^(<<<<<<<|>>>>>>>)' .
  ```

## Commit and push

1. Confirm the branch and clean state:

   ```sh
   git status --short --branch
   git rev-parse --show-toplevel
   git rev-parse HEAD
   ```

2. Commit each logical revision with its Chinese message. Inspect the resulting commits:

   ```sh
   git log --oneline -n 5
   git show --stat HEAD
   ```

3. Fetch the personal fork and verify that no concurrent remote change will be overwritten:

   ```sh
   env -u ALL_PROXY -u all_proxy git fetch origin
   git status --short --branch
   ```

4. Push normally when history is fast-forward:

   ```sh
   git push origin "$(git branch --show-current)"
   ```

   If the branch was rebased or otherwise rewritten, first record the observed remote commit and use an exact lease:

   ```sh
   observed_origin="$(git rev-parse origin/master)"
   git push --force-with-lease=master:${observed_origin} origin master
   ```

   Never use raw `--force`. If the push is rejected as non-fast-forward, fetch and integrate instead of forcing.

5. Verify that the remote ref matches the local `HEAD`:

   ```sh
   git rev-parse HEAD
   git ls-remote origin refs/heads/master
   ```

## Credentials

- Never write GitHub credentials to tracked files, `.git/config`, commit messages, shell history, or command output. Do not echo the password.
- Prefer an existing credential helper or SSH key. If username/password authentication is required, supply it only through an ephemeral `GIT_ASKPASS` helper under `/tmp` that reads environment variables, and remove the helper in a `trap` immediately after the push.
- Keep remote URLs clean (no `user:password@`).
- If authentication fails, report the failure without persisting credentials.

## Prohibited actions

- `git push --force` (raw), `git reset --hard`, `git clean -fd`, or deleting unrelated user changes.
- Committing runtime state, secrets, local-only scripts, or generated build output.
- Rewriting already-pushed commits without the user's request and an exact force-with-lease.
