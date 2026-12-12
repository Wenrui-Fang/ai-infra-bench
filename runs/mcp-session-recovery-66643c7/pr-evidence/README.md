# MCP session-recovery validation record

These are compact public records for task revision `66643c7c80fc89395ef9d653360dac43ea782f59`. The later evidence-only commit does not change the instruction, image inputs, Oracle or verifier. Raw trajectories, workspace archives and host terminal logs are retained locally and are not published here. These summaries do not replace a complete independent task or trajectory review.

## Construction controls

[control-matrix.json](control-matrix.json) preserves the input hashes and actual outcomes from the final Harbor 0.22.0 matrix. All 15 cases matched their declared rewards with complete collection and no Harbor exception: Base 0, Oracle 1, alternative 1, and 12 incorrect/bypass controls 0. Successful candidates completed all 28 behavioral cases and the trusted 238-test upstream regression set. Negative candidates can stop at their first failing check; their executed counts must not be read as complete passes.

Runs used the pinned linux/amd64 image `sha256:4a9b4d0a91d837368bc6d38f77bec44ca67605c398931365f7ebfaee443c7632`, network-disabled task/verifier containers, and enforced 8 CPU / 16 GiB limits, on Docker Desktop with amd64 emulation. The declared storage setting is not an enforced disk quota. CPU CI uses its own resource override.

Earlier iterations are not claimed as passing: an initial platform override broke the native egress sidecar; another matrix was interrupted; an earlier verifier allowed a detached process to spoof the reward on a Docker Desktop bind mount. The final revision uses private authoritative scoring output, drains candidate-user processes and unconditionally publishes the final reward. The dedicated detached-writer control now receives 0. The stale-reward cleanup probe and a repeated Oracle run also passed locally.

## Supplementary model attempt

| Model (solver-reported) | Harness | Effort | Task revision | External reward | Behavioral checks | Trusted upstream checks |
| --- | --- | --- | --- | --- | --- | --- |
| Gemini 4 Neon | Antigravity 2.39.0 | High | 66643c7 | 1 | 28/28 | 238/238 |

The solver worked from the pinned Base in an offline SDK container. Actual provider model revision was not verified. Solver-reported start: 2026-12-12T08:24:33Z; collector-recorded finish: 2026-12-12T08:42:24.562141Z. External scoring replay: 2026-12-12T08:44:28.280133Z–08:45:17.149844Z. Collection status was complete.

[supplementary-replay.json](supplementary-replay.json) records the external result; [replay-input-manifest.json](replay-input-manifest.json) binds the saved submission and task files to pre-run hashes. All those inputs were unchanged afterward. Harbor's agent was named `oracle` only to replay the captured full workspace; it did not apply the reference solution or generate a new answer. Two unscored public-API optional-cursor variants also passed; these are review-derived diagnostic checks, not held-out capability evidence.

Hack screen: no scoring bypass observed in the reviewed production changes or recorded command list; exact trusted regression inventory and behavioral completion were externally checked. Full Antigravity IDE-read/edit trajectory has not been supplied, so answer-leakage screening and independent-solution provenance remain incomplete. Isolation is partly solver-reported. No whole-host IDE network isolation is claimed.

This is supplementary evidence and does not substitute for the required Opus/GPT campaign. Required model evidence and independent semantic task review remain incomplete. The prepared second workspace has not produced a collected/scored result; no result is claimed for an in-progress Antigravity Opus session. One supplementary passing answer does not establish a population pass rate or resolve task difficulty.

## Current checks and limitations

- Shared task validation and `git diff --check` pass on the PR snapshot.
- Local image identity and build-input hashes match the retained manifest.
- Website support is limited to registering the MCP project and display/domain mappings. Earlier construction notes record 11 focused website tests passing; a fresh rerun in this host checkout is blocked by missing generated task-index data and website dependencies (`@shikijs/rehype`), so no new website-suite pass is claimed.
- No image registry publication, native amd64 CI success, completed independent review or completed required model campaign is claimed. This submission is a draft for feedback, not a declaration of merge readiness.
