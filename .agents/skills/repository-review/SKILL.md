---
name: repository-review
description: Perform or resume an independent full, incremental or pull request review of Go Content Mapper. Use for systematic design, code quality, correctness and test reviews, including verified issue triage. Does not implement fixes.
---

# Repository review

Read the applicable AGENTS.md. Use the requested checkout, not another agent's uncommitted implementation. Record the target, head SHA and dirty paths. Pin PR reviews to the remote head and the merge base with the actual target branch.

## Select the scope

- **Full** — inventory all tracked and nonignored untracked files, including configuration, templates, scripts, examples, generated files and test fixtures. Resume a matching checkpoint unless a fresh pass is requested.
- **Incremental** — compare the last reviewed tree and current inventory. Include changed content even if HEAD did not move, removals, both sides of renames and dependent modules. If the checkpoint is missing, start full coverage.
- **PR** — inspect `git diff --find-renames <base>...<head>` and related callers, tests and contracts. Keep this scope separate from full coverage. Recheck changes since the last reviewed head and dependencies affected by edits.

## Inventory and checkpoints

Use `git ls-files -z --cached --others --exclude-standard` and `git diff --name-status --find-renames`. Capture missing tracked files as deletions. Hash working file contents, recording symlinks without following them. For a clean revision use Git blob IDs. Use `bazel query //...` and reverse dependencies where available. Reconcile targets with directories, Go packages and TS import boundaries. List unavailable queries and inspect BUILD files and imports directly. Include files outside Bazel targets.

Keep ignored local state under `.go-mapper/review/<scope>/`. Use a distinct directory per PR. Keep these records current after each module and before switching tasks.

- `inventory.json` contains the revision, paths, hashes, modules and dependency evidence.
- `coverage.json` records path, reviewed hash, state and evidence. Record module and cross-module conclusions separately. Valid states are pending, reviewing, reviewed, stale and excluded. Every exclusion needs a reason. A finding does not invalidate a completed inspection.
- `findings.json` maps each finding to evidence, disposition and any issue or PR. Do not store credentials or source dumps.

Never mark a path reviewed from enumeration or a passing test. On resume, invalidate changed hashes and affected consumers. Record deleted behavior and check remaining references. After a merge, reconcile the new tree before moving the checkpoint.

## Inspect and verify

1. Read each file and its tests. Establish current intent from callers and requirements. Trace unexplained limits, environment switches and fallbacks using `git log -S` and blame. Identify what can be removed, delegated or simplified.
2. Review each module's responsibility, dependencies, public surface, algorithmic cost, ownership, failure paths and maintainability. Identify concrete refactoring opportunities independently of defects.
3. Trace analysis through contracts and editor declarations, calls through validation, serialization, IPC and Go execution, and builds through installed packages and moved deployments. Exercise cancellation, invalid input, resource pressure and process loss where relevant.
4. Check whether tests repeat implementation assumptions. Seek counterexamples, especially beyond old limits. Verify with focused tests, benchmarks or a specific source-level argument. Record reproduction conditions, observed behavior and uncertainty.
5. Search open and closed issues and pending PRs. Group findings by independently fixable cause. Route regressions in active work to the owning PR. For authorized issue creation follow the repository template, include evidence at the reviewed revision, impact and observable completion criteria. Do not file speculative duplicates.

## Finish

Re-enumerate the scope. Reconcile every path against evidence or a reasoned exclusion, including concurrent changes. Report counts, unreviewed paths, module and flow gaps, outstanding findings, issue links and verification limitations. A pass with pending, stale or unaccounted entries remains incomplete. Issue resolution is separate from review coverage.
