# Pi Agent cancellation and queued continuation

Task commit: [e90167f](https://github.com/Wenrui-Fang/ai-infra-bench/tree/e90167f517a59c98264d4bb976d08114f6cf2906/tasks/pi-abort-continuation). Pi Base is 71dca871bc80b6bc97be37f0ca3189399d651fff (0.85.1). This evidence lives on a separate branch. Full native transcripts, original commands, final source workspaces and images are retained locally. The public summary contains the validation matrix, model metadata, run identities, artifact hashes and review findings. Raw observations, JUnit reports, source diffs and complete tool trajectories are retained locally.

## Authenticity and scope

Pi [#9783](https://github.com/earendil-works/pi/issues/9783) reports stop failures in preparation between turns. [#13138](https://github.com/earendil-works/pi/issues/13138) describes queue continuation after abort on a later version. Both issues were auto-closed. This task reproduces the preparation and queue mechanism on the earlier fixed Base, without claiming a particular upstream fix release. The existing MCP session-recovery task exercises different transport semantics.

Candidate investigation also considered [#12149](https://github.com/earendil-works/pi/issues/12149), duplicated steering messages (upstream reproduction disputed), and [#5886](https://github.com/earendil-works/pi/issues/5886), broad session settlement and retry problems. The selected issue uses a complete Agent-core path and CPU-only, deterministic fixtures. The broader session problem adds retry, session persistence and compaction dependencies. The benchmark's open and historical PRs and claim issues were checked before implementation.

The verifier instantiates the public Agent, sets streamFn to a controlled Pi EventStream provider, and calls prompt, steer, followUp, abort, continue, queue clears and waitForIdle. The real agent loop executes tools, propagates cancellation, handles queues and reduces state. The faux provider yields valid tool calls and text completions; a real model or HTTP server is unnecessary because network transport is outside the bug.

| Required behavior | Independent observations |
| --- | --- |
| Stop across asynchronous phases | Provider contexts, starts and ends before and after explicit resume |
| Preserve or clear queued input | Public queue visibility, user message events, transcript and provider inputs |
| Correct FIFO and modes | Cumulative user sequence in one-at-a-time and all modes |
| No duplicate side effects | Unique append values and ordered success results after parallel completion and late response |
| Queue updates during preparation | Abort/clear/replacement, clear without abort, follow-up replaced by steering |
| Continue and settle | Public idle flag, pending tool count, signal, agent_end and fresh continue |
| Preserve regression behavior | Frozen Base inventory of 45 tests; all must actually finish |

Promises control the causal order. The parallel case waits for both tool calls to execute and the first to publish success before cancellation releases the second. The late-response case starts the next model request only after a successful write. Random scenario identifiers prevent hard-coded text answers. The trusted root process determines expected context and effect sequences, executes candidates unprivileged, validates observations and completion, and publishes both reward formats atomically.

## Build and execution

Retained image sha256:22bf2c21cbe797e444c499fe1fe30fd9bb78486b22387ab6b3f9056e97504681. The build uses the registered pi-harbor-node source-workspace template, exact Base lock and catalog SHA. Docker Desktop ran linux/amd64 on Apple Silicon. Installed Node 22.23.2, npm 10.9.8, Python 3.11.2. The same-release model catalog predates the cutoff. No external model or package service is used in the task runtime.

The coding-agent build baseline (2242 tests, 3 failed suites, 50 skipped) is distinct from the 45 focused upstream tests that grade this task. The package-local Vitest config omits an AI subpath alias; the verifier uses Pi's shared vitest.base.ts, as specified in the instruction. Root npm run check at Base exits 2 from existing TypeScript diagnostics in Pi AI/model-catalog files. Source mode is intentional. These diagnostics are recorded, and the frozen task asks for the focused regressions.

Run from the task repository:

```bash
T=tasks/pi-abort-continuation
I=ai-infra-bench/pi-abort-continuation:base-71dca871bc80
python3 templates/pi-harbor-node/build.py --platform linux/amd64 "$T"
python3 .github/scripts/task_ci.py validate pi-abort-continuation
python3 .github/scripts/task_ci.py cases --task pi-abort-continuation
agent=$(python3 .github/scripts/task_ci.py prepare-case --task pi-abort-continuation --image "$I" --case "$case" --output "$OUT")
harbor run -p "$OUT" -a "$agent" --env docker --cpus limit --memory limit
```

Harbor 0.28.0, timeout multiplier 1, 8 CPU and 16 GiB, no-network for both task phases. For full workspace collection, retain the original artifacts field while injecting the retained image. The formal CI case preparer disables full workspace collection and preserves the incremental collector.

## Verifier history

- Initial amd64 global platform override caused Harbor's native sidecar to fail to start. Logs retained. Removing the override allowed the same canonical amd64 image to execute.
- Initial 16-case verifier accepted a deliberate retry of an already committed tool after a delayed model response. The 17th case detected the repeated side effect. The original positive reward is preserved in gap.
- The first GPT answer added tests at the end of the existing upstream file. Hash-only protection incorrectly rejected this allowed addition. The final verifier verifies the original test lines are preserved, then runs independently frozen Base test files. Positive and negative controls distinguish additions from replacement of existing assertions.
- Independent normal-path challenge showed the initial reservation alternative could deliver cleared input if preparation ended without cancellation. The final three cases test clear/replacement during active preparation. The old reservation is retained as an incorrect control. Oracle defers the queue drain until preparation; the correct alternative previews and refreshes the reservation before committing it.
- On emulated amd64, a few original Vitest subprocesses exited with signal 11. Preserve these as infrastructure incidents and use repeated full successful regressions. A crash earns zero for that particular attempt.
- Security probes exercise FIFO/symlink rejection, cleanup, stale reward directories and symlinks, root-owned scoring files and mode 0644. Early exit, fabricated observations and skipped upstream regression controls earn zero. Observation workers are unprivileged and emit data through pipes. Candidate code executing in the same worker is not a cryptographically isolated observation source; manual trajectory and source review complement the controls.

## Rollout policy and history

Two GPT-6.1-sol High runs (Codex CLI 0.174.0) and two Claude Opus 5.5 High runs (Antigravity CLI 1.6.0) were attempted with existing subscriptions. All four were quota-interrupted. Each result and final workspace was preserved and scored. The original model trial task was 95d8995. Regrades at 5206212 and e90167f change grading and curator-only controls, with identical developer instructions, Base and image. Regrades replay the exact Base-relative tracked patch and untracked archive from each completed collector, and validate replay hashes. No new API purchases were made. A later GPT-6.1-sol High run on e90167f completed normally (exit 0) and passed 20/20 behavior and 45/45 original regressions, with a clean manual hack screen. A supplemental Gemini Neon Medium trial (Antigravity CLI 1.6.0) at e90167f also completed normally and earned 1 (20/20 behavior, 45/45 upstream), with a clean manual hack screen. All five code-bearing submissions passed final grading.

The local records retain native transcripts and CLI tool-event streams. The public summary includes aggregate results, hashes and review conclusions. The original records remain local; their hashes identify the precise artifact copies.
