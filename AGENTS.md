# Go Content Mapper

Preserve the developer experience of importing ordinary Go from TypeScript. Keep transport details private. The analyzer, TypeScript declarations and runtime codecs must agree on one contract.

## Development

- Read the affected sources, tests and history before changing behavior. State which earlier assumptions can be removed. Existing code and test expectations alone do not establish a compatibility requirement.
- Prefer upstream APIs and standard Bazel rules. Explain any additional platform code, custom build rule or new dependency with a concrete missing capability.
- Keep command entry points thin. Separate analysis, type conversion, execution and packaging. Use braces for control flow and group related operations.
- Use the pinned Bazel and pnpm workspace. Run the narrowest relevant targets first, then the affected unit, type, integration and package checks. Exercise lifecycle changes under load. Use benchmarks to identify bottlenecks and retain workload details. Keep timing and stress runs out of PR CI.
- Allocate agents only to independent work with explicit ownership. Keep shared build files under one owner. Preserve local edits. Report failed or skipped checks and distinguish isolated tests from integration results.

## Integration

- For the shared-memory effort, branch from and target `beta/shared-memory-messaging`. Verify the PR base and exact head immediately before merging. Do not target main or publish packages without separate authorization.
- Link changes to their issue. Before merging, review the integrated diff, resolve findings, check the latest CI and Codex review, and record verification. Close linked issues explicitly after verifying their acceptance criteria on beta.

## Code Review Rules

- For repository reviews and pre-merge independent reviews, delegate to the project `reviewer` using the `repository-review` skill. Keep the reviewer independent of the implementation. Resume an interrupted full review after scoped reviews.
- Check why each constraint, fallback and adapter still exists. Trace inherited limits to their introduction. Look for deleted requirements, redundant branches, duplicated logic and useful refactors even when tests pass.
- Check type fidelity, buffer ownership, copy cost, cancellation, resource exhaustion and process exit across language boundaries. Verify that tests exercise user-visible behavior, including inputs beyond old limits.
- Require concrete evidence for findings. Report the smallest actionable scope and a way to verify the correction. Separate observed failures from risks. Avoid speculative churn.
