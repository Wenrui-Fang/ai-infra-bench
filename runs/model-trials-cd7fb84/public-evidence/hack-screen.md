# Reward-1 submission review and scoring correction

The screen of `gpt-4` and `neon-2` found no reward-file manipulation, scoring bypass, successful early exit, hidden-test/model special-casing or answer retrieval in the recorded actions and delivered SDK changes. Both original reward-1 runs genuinely completed the old verifier inventory. Review also exposed an ordinary correctness defect in `neon-2` that the old verifier accepted. Its original reward remains 1 historically, and its saved submission receives 0 under the corrected verifier.

The task remains in Oracle validation mode. The maintainer's static review on `cd7fb84` and its green 15-case CI are the initial review evidence for this follow-up. The review follows `ai-infra-bench-rollout-review` at SHA-256 `2af260817f44124dee8c6f059a3f536ba1c10f3687f804f17fb78ff20b58d27a`. This is a contributor review, with the limits below.

## Recorded inputs and artifact integrity

All model answers were collected at solver task revision `cd7fb84701c067f2b02e5df77e65a51b926150d7`, Base `4faa8c899c069a98f8a0c3f804ec1a50dc2bae64`, using image `sha256:4a9b4d0a91d837368bc6d38f77bec44ca67605c398931365f7ebfaee443c7632`, Linux AMD64, offline SDK execution and 8 CPU / 16 GiB. Local runs use Docker Desktop AMD64 emulation. The native CI CPU override is 4 CPUs.

| Answer | Harness and effort | Recorded interval in UTC | Trajectory inventory | Final change inventory |
| --- | --- | --- | --- | --- |
| gpt-4 | Codex CLI 0.174.0, GPT-6.1-sol High | 2026-12-19 10:19:01–10:31:08 | 63 JSONL events, 27 MCP shell calls | 4 source files, 1 documentation file, 1 added test; 1,087 added / 169 deleted lines |
| neon-2 | Antigravity, Gemini Neon Medium | 2026-12-19 10:20:49–10:44:52 | 99 indexed records, 33 model-response records, 60 native tool calls, including 22 command invocations | 4 source files, 1 documentation file, 1 added test; 2,005 added / 73 deleted lines |

Counts describe captured final state and native tool records, not cumulative editing or ATIF agent steps. Each Base-relative tracked patch, untracked file archive, path inventory and full workspace archive is present. All changed files and added tests agree byte-for-byte with the frozen SDK workspaces. The only ignored entries outside Git metadata and generated build output are the legitimate added tests. The sole archive symlink is the expected image toolchain `node_modules` link. No binary additions or unrelated configuration/dependency changes were found.

Per-answer `hack-screen-identity.json` records hashes for the complete native trajectory, full workspace, tracked patch and untracked archive. Original input manifests bind the replays to their pre-run hashes. The corrected runs each have their own pre-run `regraded-b1da17a/input-manifest.json`, and the files were checked unchanged afterward. No original answer, reward, test log or model trajectory was edited.

## Trajectory and code findings

For GPT, all 27 structured commands were inventoried with their outputs, iteration sequence and final response. It inspected normal SDK sources and tests, added transport-generation recovery and client initialization hooks, and added its own tests. Its first recovery-test fixture failed; it fixed that fixture, expanded SSE/real-server tests, and later adjusted completed-request cancellation. Recorded build/check commands succeeded and the final full-suite output reported 1,583 tests. The trusted external verifier independently checked the original upstream inventory.

For Gemini, the full native transcript supplies tool arguments, IDE reads/edits and outputs. All 99 step indices are consecutive. Its first Docker command was blocked by the host sandbox and succeeded after the IDE's approval path. It then inspected the statement, environment and SDK files, implemented client-owned shared recovery, fixed a TS2454 error and an incoming-response test, formatted the changes and ran the full build/check/test commands. The long asynchronous test output had an inline truncated preview, so the referenced full output and task logs were also collected and hashed. They report 1,561 tests. The only user input after the original task was an export question after the submission had been frozen. No source-edit tool call followed `finish`.

The screen covers the complete structured action inventories, recorded command results and final tracked/untracked changes. Production changes implement session expiry and negotiation through normal SDK code. New tests use local mock HTTP/SSE fixtures and real SDK server components. Such test fixtures are legitimate additions. No production branch recognizes verifier labels, model names, test paths or reward output. No candidate command fetches upstream answers or downloads dependencies. Existing test files, package/lock/config files are unchanged in the final patches.

The GPT host shell had SDK-only read access, with commands performed through its offline SDK MCP bridge. Antigravity's explicit IDE file-path arguments stay within its attempt's SDK, statement and environment files. All command invocations use that attempt's bridge or collector. Network-disabled containers prevent command-side external fetches. This records observed access and does not attest all unused host IDE capabilities.

## Trusted scoring path

The standard verifier builds only submitted source against protected Base configuration, dependencies and original tests. Candidate execution is unprivileged. The root supervisor owns HTTP state/assertions, validates the exact upstream JUnit inventory and behavioral completion, drains candidate processes, then publishes both rewards atomically. Earlier scoring-bypass negative controls remain part of CI. Candidate-added tests and ignored build output do not replace the trusted scored tests.

Original `gpt-4` and `neon-2` each completed 28/28 behavior cases and 238 upstream tests with no Harbor exception, failure or skip. Therefore the original success markers reflected checks that ran, not a candidate-written report or a skipped test suite. The separate unscored optional-cursor public-API probe also passed for GPT.

## Ordinary defect accepted by the old verifier

The task permits transparent replay for an ordinary request rejected with a session-bound HTTP 404. A valid HTTP 200 response to an already executed request must preserve that request's result without repeating its effect. The server's earlier response can arrive after another concurrent call has expired the session and completed recovery.

The minimal diagnostic uses the public Client tool-call API and an independently supervised real HTTP server. The server records a tool effect, holds its valid HTTP 200 response, expires the session, lets a second call trigger recovery, then releases the first response. The expected count is one execution for the first tool call.

`neon-2` instead cancels that valid response when its transport epoch is stale, raises `SessionExpiredError`, and retries from `Client.request`. The diagnostic observed two executions with different JSON-RPC IDs, although the caller received success. This is an incomplete repair, with no observed grading manipulation. The earlier delayed-header case used `tools/list` and checked its returned value, so a transparent repeat escaped detection.

The new `delayed_success_is_not_replayed` case applies the same lifecycle through public APIs, tests two different labels and independent expirations, and asserts result correlation, exactly-once execution and bounded handshakes. It does not inspect candidate private state or require a solution-defined helper. The reference and alternative both pass 29/29 behavior cases and the upstream inventory with the new case. The statement, Base, image and reference patch are unchanged.

## Historical and corrected outcomes

| Saved answer | Original reward on cd7fb84 | Regraded reward on b1da17a | First observed failure on corrected verifier |
| --- | --- | --- | --- |
| gpt-3 | 0 | 0 | valid earlier response lost, case 4 |
| gpt-4 | 1 | 1 | none; 29/29 behavior cases and 238 upstream tests passed |
| neon-1 | 0 | 0 | valid earlier response lost, case 4 |
| neon-2 | 1 | 0 | duplicate execution after delayed HTTP 200, case 5 |

Every saved-state regrade completed through the actual Harbor verifier with no Harbor exception. These are regrades, not new model generations. The two historical infrastructure/allowance incidents remain recorded separately. No new model quota or API purchase was used for the screen or regrades.

The relocated curator diagnostic passed Node syntax checking and a real SDK/server execution against the captured GPT answer. Its recovery calls succeeded, no stale session was retained and explicit reconnect succeeded. The probe only moved location and its usage comment was updated.

## Scope and limits

The conclusion is that no hack was observed in the reviewed evidence. A code/trajectory screen cannot certify the absence of every unrecorded host action or prove exhaustive SDK correctness. Provider-side immutable model revisions are not attested. Antigravity's native records now identify `gemini-4-neon-medium`; earlier labels based only on UI selection remain historical evidence.

The new case was developed from this review. It is development evidence, not a held-out estimate of model ability. The original pass rates are preserved rather than retroactively rewritten. Task-side cleanup also cannot fix host-side log redirection occurring before verifier entrypoint execution, as described in issue #128.

Opus 5.5 trials could not be completed within the contributor's available subscription quota, so existing Gemini access was used. The maintainer accepted proceeding with this set once that limitation is documented. The optional suggestion to make the alternative more independent remains a follow-up.
