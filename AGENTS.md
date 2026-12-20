# Go Content Mapper

Preserve the developer experience of importing ordinary Go from TypeScript. Keep transport details private. The analyzer, TypeScript declarations and runtime codecs must agree on one contract.

## Development

- Read the affected sources, tests and history before changing behavior. State which earlier assumptions can be removed. Existing code and test expectations alone do not establish a compatibility requirement.
- Prefer upstream APIs and standard Bazel rules. Explain any additional platform code, custom build rule or new dependency with a concrete missing capability.
- Keep command entry points thin. Separate analysis, type conversion, execution and packaging. Use braces for control flow and group related operations.
- Use the pinned Bazel and pnpm workspace. Run the narrowest relevant targets first, then the affected unit, type, integration and package checks. Exercise lifecycle changes under load. Use benchmarks to identify bottlenecks and retain workload details. Keep timing and stress runs out of PR CI.
- Allocate agents only to independent work with explicit ownership. Keep shared build files under one owner. Preserve local edits. Report failed or skipped checks and distinguish isolated tests from integration results.

## Documentation

- Before editing a guide, identify the reader's task and what changed for them. If the change does not affect how they use, configure or troubleshoot the project, leave the guide alone.
- Read the surrounding section. Put guidance where the reader needs to make a decision. Rewrite or remove overlapping text so the section makes sense without the issue, PR or change history.
- Include implementation details only when they explain a choice, limitation or recovery step. Summarize relevant verification in the PR.

## Integration

- Branch from and target the repository's default branch unless explicitly instructed otherwise.
- Link changes to their issue. Verify acceptance criteria before closing linked issues.
- Follow the [pull request guidance](CONTRIBUTING.md#before-opening-a-pull-request). Write for a reviewer of the current diff. Explain the impact, separate the test plan from observed results and remove superseded claims when the approach changes.
- Apply the [independent review requirements](CONTRIBUTING.md#independent-review-for-ai-assisted-changes) before opening an AI-assisted PR (including a draft), updating its head or marking it ready. Use a reviewer who did not contribute to the change. Hold submission until all blockers are resolved and the recorded review covers the current base, head, claims and evidence.
- When creating or updating issues and PRs, apply relevant existing labels. Check linked issues for labels that also fit the PR. If none fit, skip labeling. Create labels only on request.
- Before merging, review the integrated diff, resolve findings, check the latest CI and review results, and record verification. Verify the PR base and exact head immediately before merging.
- Do not publish packages without explicit authorization.

## Code Review Rules

- Keep repository and pre-merge reviews independent of the implementation. Resume an interrupted full review after scoped reviews.
- Compare the full diff and proposed PR description with the linked issue. Check that each change belongs in the affected module, that new requirements are justified and that the evidence supports the claimed behavior on the stated platforms.
- Check why each constraint, fallback and adapter still exists. Trace inherited limits to their introduction. Look for deleted requirements, redundant branches, duplicated logic and useful refactors even when tests pass.
- Check type fidelity, buffer ownership, copy cost, cancellation, resource exhaustion and process exit across language boundaries. Verify that tests exercise user-visible behavior, including inputs beyond old limits.
- Read each changed documentation section in full from the target reader's perspective. Check that they can tell when the guidance applies, what to do and what to expect. Flag accurate details that obscure those answers.
- Require concrete evidence for findings. Report the smallest actionable scope and a way to verify the correction. Separate observed failures from risks. Avoid speculative churn.
