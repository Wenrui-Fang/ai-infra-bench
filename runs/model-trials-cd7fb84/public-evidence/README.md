# Current review status

[Completed reward-1 screen and scoring correction](hack-screen.md) supersedes the pending-review notes below. The four original rewards on cd7fb84 were 0, 1, 0, 1. Regrading the same saved submissions on b1da17a gives 0, 1, 0, 0 after adding the successful-call non-replay check. No new model generation was run. Original per-attempt results remain unchanged.

Opus 5.5 was unavailable within the contributor's available subscription quota for these trials, so existing Gemini access was used. The maintainer accepted proceeding with this substitution once documented.

The complete native transcripts have now been collected locally. Public tool trajectories for the two originally passing answers are included, with thinking fields omitted; tool arguments and outputs are retained. These public views do not replace the unchanged original files whose hashes are recorded. The code/trajectory screen found no grading manipulation or answer retrieval in the reviewed material, and found an ordinary Neon correctness defect accepted by the earlier verifier.

The following original report is retained as historical context.

# MCP session-recovery model evaluation on cd7fb84

All saved submissions below were scored with the standard verifier at task revision `cd7fb84701c067f2b02e5df77e65a51b926150d7`, using pinned image `sha256:4a9b4d0a91d837368bc6d38f77bec44ca67605c398931365f7ebfaee443c7632`, offline verification and 8 CPU / 16 GiB limits. These records are observed scores with review limitations, not a declaration that all contribution requirements are satisfied.

| Completed independent attempt | Harness | Effort | Reward | Behavior checks | Upstream checks |
| --- | --- | --- | --- | --- | --- |
| GPT-6.1-sol, gpt-3 | Codex CLI 0.174.0 | High | 0 | 3 passed before failure at case 4; total inventory 28 | 238 passed |
| GPT-6.1-sol, gpt-4 | Codex CLI 0.174.0 | High | 1 | 28/28 | 238 passed |
| Gemini Neon, neon-1 | Antigravity | Medium | 0 | 3 passed before failure at case 4; total inventory 28 | 238 passed |
| Gemini Neon, neon-2 | Antigravity | Medium | 1 | 28/28 | 238 passed |

Both completed reward-zero attempts fail `delayed_old_session_header`: a valid earlier request response is lost after recovery. The gpt-3 implementation explicitly cancels the body and raises an expired-session error whenever the response generation differs. Reward-zero attribution is to the candidate's handling of an otherwise valid response. Tests stop after the first failure, so remaining cases are unexecuted.

Additional attempts are retained in the inventory. `gpt-1` stopped because its offline MCP tool required approval while CLI approvals were disabled, before any SDK command ran. `gpt-2` began implementing but hit the ChatGPT subscription limit. Its captured partial state scored 0 at the initial recovery case. These incidents are not silently replaced or claimed as completed model solutions.

Each graded attempt replays its complete collected workspace into the pinned Base and then invokes the normal Harbor verifier. Harbor's agent label `oracle` is only a replay mechanism here; it does not apply the reference patch or generate an answer. Every replay completed without a Harbor exception. Source archives match the frozen SDK workspaces. The reward-1 GPT answer also passed two unscored public-API optional-cursor variants.

## Evidence limits and outstanding review

- CLI model and effort labels are the recorded launch request. Gemini labels follow the user's Antigravity model selection. Immutable provider model revisions are not independently attested.
- Full Codex JSONL trajectories, terminal logs and complete submission archives are retained locally. This public bundle includes their hashes and trusted verifier results, not private raw trajectories.
- Antigravity's complete conversations and IDE action records have not been supplied. Terminal bridge records capture container commands only. Whole-host IDE access isolation is not claimed.
- Full code and trajectory hack screens for both reward-1 submissions remain pending. No completed hack-screen certification is claimed.
- Gemini was used in place of Opus at the contributor's choice. Acceptance of that substitution remains with the maintainers. This does not establish completion of the explicitly required Opus trials.

Each attempt directory contains its summary and available trusted verification results. Original rewards and interruptions remain preserved.
