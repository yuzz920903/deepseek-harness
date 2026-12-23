---
name: dsh-update-local-deployment
description: Use when asked to sync the latest deepseek-harness revisions from the main repository into the personal fork, resolve conflicts, validate the result, and optionally rebuild or redeploy the local dsh service.
---

# Sync Upstream into the Personal Fork

Synchronize `https://github.com/deepseek-ai/deepseek-harness.git` (`upstream/master`) into the personal fork `https://github.com/yuzz920903/deepseek-harness.git` (`origin/master`), preserve the fork's own revisions, resolve conflicts, validate the result, and publish to the personal fork when requested.

## Remotes and invariants

- Run this workflow in the personal fork checkout, not in the upstream main checkout.
- `origin` must point to `https://github.com/yuzz920903/deepseek-harness.git`; `upstream` must point to `https://github.com/deepseek-ai/deepseek-harness.git`. Never embed credentials in remote URLs or `.git/config`.
- Never discard local work with `git reset --hard` or `git clean -fd`. If the worktree is dirty, commit the intended revision under [dsh-push-personal-fork](../dsh-push-personal-fork/SKILL.md) or preserve it in a temporary stash, then restore it before finishing.
- Rebase the fork's own commits onto `upstream/master` by default, matching the repository's branch-refresh policy. Use merge-forward only when the user explicitly asks to preserve personal commit identities. Never publish rewritten history with raw `--force`.

## Workflow

1. Inspect the checkout and remotes:

   ```sh
   git status --short --branch
   git remote -v
   git log --oneline -5
   git describe --tags --always
   ```

   If `origin` or `upstream` is missing or points elsewhere, correct the URLs using the clean HTTPS URLs above.

2. Fetch both remotes. On hosts where a SOCKS `ALL_PROXY` breaks Git TLS, unset the proxy variables for Git only:

   ```sh
   env -u ALL_PROXY -u all_proxy git fetch upstream
   env -u ALL_PROXY -u all_proxy git fetch origin
   ```

3. Compare the fork with upstream:

   ```sh
   git rev-list --left-right --count upstream/master...HEAD
   git log --oneline --decorate HEAD..upstream/master
   ```

   If upstream has no new commits, report that and stop unless a local rebuild or redeploy was also requested.

4. Preserve any uncommitted work before integrating. Prefer committing the intended revision first; never overwrite unrelated files in a dirty worktree.

5. Integrate upstream changes:

   - When `HEAD` has no personal commits ahead of `upstream/master`, fast-forward: `git merge --ff-only upstream/master`.
   - Otherwise record the current remote head, rebase, and resolve each conflict:

     ```sh
     observed_origin="$(git rev-parse origin/master)"
     git rebase upstream/master
     ```

     For each conflict, inspect both sides, keep upstream's current behavior and contracts, and re-apply the personal revision on top. Stage the resolved files with `git add`, continue with `git rebase --continue`, and never blindly choose `ours` or `theirs`. If the conflict is semantic or the intended behavior is unclear, stop and report it instead of guessing.

6. Validate the combined result. Run the checks that cover the conflicted or changed areas, plus the build gates below when the change reaches packaged surfaces:

   ```sh
   git diff --check
   rg -n '^(<<<<<<<|>>>>>>>)' .
   pnpm run build:artifacts
   pnpm run build:check
   ```

   For a conflict in a specific package, run its owning Vitest files and relevant doc/hygiene gates. For a UI or composer change, run the relevant focused browser tests. Do not run the full suite by default.

7. Publish to the personal fork after validation:

   - Fast-forward history: `git push origin master`.
   - Rebased history: `git push --force-with-lease=master:${observed_origin} origin master`.
   - Never use raw `--force` or overwrite a remote head that moved after it was observed.

   ```sh
   git rev-parse HEAD
   git ls-remote origin refs/heads/master
   ```

   The two commit IDs must match. Follow [dsh-push-personal-fork](../dsh-push-personal-fork/SKILL.md) for commit messages, credential handling, and public-content checks.

## Optional local rebuild and redeploy

These steps apply only when the user asks to refresh the local service or the updated revision affects the running service:

1. Build native addons before sandbox or persistence tests:

   ```sh
   pnpm --dir native/system run build:native
   ```

2. Check for a local `./dsh-service.sh` helper before invoking it. These helper scripts are intentionally untracked and may not exist in a fresh clone. When present and requested:

   ```sh
   ./dsh-service.sh status
   ./dsh-service.sh clear --dry-run
   ./dsh-service.sh clear
   ```

   Report any deleted counts and verify that the service is running with the expected build. Do not assume `./rebuild-install.sh` exists in every checkout; inspect it before use.

## Conflict rules and environment

- Preserve upstream architecture, event contracts, and test expectations; re-express local revisions against the new code rather than restoring obsolete implementation details.
- If upstream already implements the local revision, stop and ask whether to drop the duplicate before continuing.
- Node must satisfy the repository's engine range (`^24.22.3 || >=26.13.1`). Use the checkout's configured runtime rather than `/usr/bin/node` when it is older.
- Keep `git status` clean at the end except for explicitly local, untracked helper files that the user asked to retain.
