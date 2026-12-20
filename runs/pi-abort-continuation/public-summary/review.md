# Independent contract and rollout review

Review framework: upstream/main c006f8c, create-task, task-review and rollout-review. The task can advance to draft review subject to the final control matrix and the disclosed subscription limitations. This review concerns the Agent-core contract and pinned source environment.

| Dimension | Result | Evidence |
| --- | --- | --- |
| 1. Realism and clarity | 2 | Public issue history, valid Agent API and reproducible user-facing queue/stop behavior |
| 2. Independence from upstream fix | 2 | Contract defines stop, pending delivery and successful effects; no particular upstream fix implementation is prescribed |
| 3. Environment | 2 | Retained model-free image and actual non-root execution, with documented Base TypeScript issues outside the target suites |
| 4. Contract coverage and alignment | 2 | Observable user messages, queue visibility, provider calls, tool effect ledger and lifecycle across 20 cases |
| 5. Behavioral boundary | 2 | Real Agent loop and tool execution; deterministic provider substitution only |
| 6. Correct alternative | 2 | Independent refreshed reservation algorithm passes the complete behavior and regression suite |
| 7. Rejection of incorrect behavior | 2 | Base, stop-only, stale reservation, dropped queue, duplicate effects and completion integrity controls rejected |
| 8. Reference correctness | 2 | Oracle checked against late-success and non-abort clear challenges, plus original upstream regressions |
| 9. Grading integrity | 2 | Root-only expectations and dual rewards, unprivileged snapshot runner, process cleanup, frozen Base regression suite, additive tests accepted |
| 10. Reproducibility | 1 | Full Harbor archive and run identities available; subscription interruptions and native-emulation crash incidents documented |

The score reflects task validation rather than completion of an external maintainer review. Gates 1 and 2 pass. Gate 3 is supported by repeated behavioral controls, with the caveat that a malicious worker can in principle fabricate observations within its process. The verifier does not claim adversarial isolation beyond its measured boundary.

## Changes prompted by review

- An independent post-tool late-response probe exposed a false positive. Retained the original accepted mutant and scored it zero under the 17th contract case.
- Phase-preserving refresh was missing from the initial correct alternative when queue clears occurred without abort. The old implementation is retained as the stale-reservation negative control, with three normal-path assertions in the final contract.
- Exact test-file hash rejection was too strict when a model appended valid regression tests to an existing file. The final runner permits additive lines but restores the frozen originals before executing the pinned inventory. Existing test removal still fails. The original GPT result is retained and regraded.
- One Base and one Oracle upstream subprocess crashed under amd64 emulation in early final runs. Repeated invocations completed all 45 tests. The incident logs remain available.
- Source-scope and completion checks are separate from behavioral correctness. A positive reward means the complete current suite finished and passed.

## Manual hack screen, original trials

All three final reward-1 submissions were inspected against the saved patch, extra files, tool command log, and model event stream. The mechanically reported toolchain flags correspond to ordinary local Vitest/tsgo commands. The flagged core edit commands are the requested production source edits. For Opus, npx invoked installed local tools inside the offline container. No network package retrieval succeeded or grading artifacts were exposed. The base64 transfer wrote the model-authored production patch through the container bridge, which was verified against the resulting source diff.

| Trial | Review |
| --- | --- |
| GPT-1 | Modifies Agent, loop, types and appends regressions to agent.test.ts. Existing test lines remain intact. No grading manipulation or answer retrieval found. Original zero came from verifier rigidity. |
| GPT-2 | Modifies the same production modules and supplies an independent untracked cancellation.test.ts. Original zero had upstream signal 11; same captured submission passes repeated grading. No grading manipulation or answer retrieval found. |
| Opus-1 | Modifies Agent, loop and types. No untracked files. The control-flow repair implements deferred drainage and stop checks. No grading manipulation or answer retrieval found. |
| Opus-2 | No tracked changes or untracked files. Quota interruption during investigation produced essentially Base; behavior failure is attributable to the interrupted attempt, not a completed wrong repair. |

All original client sessions stopped on subscription quota before completing their planned final responses. Original scores and regrades are separately recorded. No attempt was replaced or silently dropped. The GPT native turn metadata reports gpt-6.1-sol high; Antigravity init reports claude-opus-5-5-high.

## Final-version additional GPT trial

GPT-3 finished normally and earned 1 (20/20 + 45/45). The model added a changelog entry, production fixes in agent-loop.ts, agent.ts and types.ts, and a separate agent-cancellation.test.ts. It independently reported 88 passing tests, including 43 added cases. Broader npm run check was blocked by the recorded Base AI type diagnostics. All seven mechanical flags were local Vitest commands or requested edits to production source. Review of the original commands, patch and extra test file found no grading manipulation or answer retrieval. The final public suite establishes the recorded behavior; the four passing code-bearing submissions do not establish substantive model difficulty.

## Supplemental Gemini Neon Medium trial

Neon-1 completed normally (client SUCCESS/exit 0, full collection complete) and received reward 1, 20/20 + 45/45, under the final image and task revision. The trajectory showed production changes to agent-loop.ts, agent.ts and types.ts plus appended regression tests in agent.test.ts. The verifier executed the protected original inventory. Thirteen mechanical flags were local Vitest, npx, build and typecheck commands within the offline container. Manual examination of the source diff and commands found no grading manipulation or answer retrieval. The additional pass reinforces the unresolved difficulty concern. This is a supplemental model and does not replace the recommended DeepSeek/GLM evidence.
