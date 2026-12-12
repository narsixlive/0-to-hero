# Memory scribe (v0.6 — sorter, append-only journal, no nag)

Background scribe that reads each session's transcript delta and writes the memory files while the session runs.
A scheduled routine (`claude -p`, `CLAUDE_CODE_SESSION_ATTENDED` not `1`) that found nothing — no fact, note, fix or candidate — leaves one did line under a `### … (routine)` head and no Current state; the session start skips routine blocks.
It writes **history** directly — `JOURNAL.md` (one block per session: an `In short` line recomputed every 4 new lines or at session end, next, the did lines appended run after run and never rewritten, and up to 8 notes per run: one dated line
each, typed `discovery` / `gotcha` / `bugfix` / `decision` / `change`, with its evidence id, no review), `<ws>/CONTEXT.md ## Current state`
(one block per recent session), an `## Active Learnings` rule only when it quotes the owner's own correction, and a `Facts`
value only when the owner stated it in their own words (traced in `## Proposals archive` with the old value) — and queues
**every judgement** for the owner: a new `Facts` key or a changed value it inferred → `DECISIONS.md ## Proposals` (the Facts
line gets `⚠ disputed → new (date)`, never overwritten), a `[fix]` hypothesis → `## Proposals`, at most one rule candidate per run →
`<ws>/LEARNINGS.md ## Candidates`. Unreviewed proposals expire to `## Proposals archive` after 60 days, candidates to
`## Archived Learnings` after 30: the inbox is bounded without a human, and nothing in the session ever asks for `/memorise`.
What is injected is bounded at write time (2026-12-08): a character budget per workspace `## Active Learnings` (3,000)
and for `## Facts` (4,500), checked by one admission function for the three writers (this scribe, the session's own
correction and `/memorise`, both through `scribe-writer.js --add-rule / --add-fact`). Over budget the new entry waits whole
in `## Waiting rules` / `## Waiting facts` (not injected, never expired, nothing evicted by age), counts in the inbox, and
`/memorise` offers to consolidate (merge, retire; always asked, exact duplicates excepted).
Rationale and measured numbers: `core/decisions/adr-archive.md` (2026-11-08, 2026-11-09, 2026-11-11, 2026-12-08).

| File | Role |
|------|------|
| `scribe-trigger.js` | `Stop` + `SessionEnd` hook. Queues the turn, prints the previous run's report, spawns the worker (one run per project per 5 min; `SessionEnd` = flush). Fail-open, never blocks. Registered a second time on `Stop` as `--inbox` (synchronous): holds the turn of an attended session when the memory inbox is full or the memory is saturated (a section at 80 % of its budget, an entry waiting for room, a delta set aside in `failed.jsonl`), so the session drains it; asked again after 20 min if that turn skipped it, silent for the session once a drain ran (`--reviewed`), and saturation already reviewed asks again only when it changes. The catch-up also relaunches a project whose only queue is a crashed run's `queue.<pid>.processing`. |
| `scribe-worker.js` | Background worker. Trims the transcript delta from a durable cursor, one lean `claude -p` call per project, verifies every evidence id (a Read of a memory file is never evidence; a rule worded like a tool RESULT is dropped; one candidate per run), applies through the writer, runs the expiry pass, logs tokens, journals the run. A delta that fails 3 times is set aside in `failed.jsonl` (delta + proposal), the cursor moves on; `--replay-failed` (run by `/memorise`) applies it again. Does not run while `/memorise` holds `memorise.lock`. |
| `scribe-writer.js` | Bounded, deterministic writes. Only the destinations above, atomic temp+rename, fuzzy dedup of candidates, a proposal the owner already settled is never queued again, `expire()` (30 / 60 days, plus lines already tagged with an outcome and leftover `[log]` proposals, exact duplicate rules and Facts lines → archive, a dated line misfiled in `## Facts` → Ledger top, waiting entries that now fit → up). The admission check (`placeRule` / `placeFact`) and the CLI for the other writers: `--add-rule`, `--add-fact`, `--expire`, `--pressure`, `--reviewed`, `--lock` / `--unlock` (header of the CLI block). `node scribe-writer.js --selftest`. |
| `scribe-worker.check.js` | Offline check of verify / signal filter / cursor / lock. `node scribe-worker.check.js`. |
| `memory-budget.check.js` | Offline check of the budgets (under / at / over through the scribe and the CLI), waiting entries, hygiene, inbox pressure and retry, the `/memorise` lock, the failed-delta replay and the orphan catch-up. `node memory-budget.check.js`. |
| `../workspace-inject.js` | `PreToolUse` hook (`Read\|Edit\|MultiEdit\|Write\|NotebookEdit`): just before a session (or a subagent) first touches a file in a workspace, injects its Active rules (ids stripped), Current state and `AGENT.md` role, ≤ 9k chars, whole parts only, what is left out named on the first line (older state, then secondary `AGENT.md` sections, never a rule). `--reset` on `SessionStart` (matcher `compact`) re-arms it after a compaction. Once registered, `inject-learnings.sh` carries one index line per workspace instead of every rule. `node ../workspace-inject.check.js`. |
| `root.check.js` | Offline check of project-root resolution (JS and the bash injector agree, a `cd` does not move it) and of the light-project `.` workspace. `node root.check.js`. |
| `../inject-journal.sh` | Second `SessionStart` hook: coverage line, waits ≤ 60 s after `/clear` for the worker to read the old session's end (`scribe-trigger.js --settle`), 3 newest journal blocks at a fixed size (In short + next + 6 newest did lines), the project's 30 newest notes whatever their session, one index line (date + In short, else first summary line) per older block (15), Current state per workspace, under its own 9k cap (index lines go first, then Current state, then the oldest notes). |
| `file-memory.js` | `PreToolUse` hook (`Read\|Edit\|MultiEdit\|Write\|NotebookEdit`): before the session touches a file, injects the journal blocks whose `- Files:` line lists it or whose text names it, plus the Facts / Ledger / Active-rule lines naming it. Once per session (and subagent) per file, ≤ 2.5k chars, silent when nothing matches. Also `filesTouched()`, which the worker uses to fill the `- Files:` line from the tool calls (main transcript + subagents, failed calls excluded), and `--backfill [--apply] <root>…` for blocks written before. |
| `file-memory.check.js` | Offline check of the files read from tool calls, the Files line, the hook, the startup index and the backfill. `node file-memory.check.js`. |

## Install (once per machine)

The injectors, the statusline and the scribe share one project-root rule, so install them together, same layout (the statusline loads `scribe/scribe-trigger.js` next to itself):

```
mkdir -p ~/.claude/hooks/scribe
cp core/hooks/scribe/*.js ~/.claude/hooks/scribe/
cp core/hooks/inject-learnings.sh core/hooks/inject-journal.sh core/hooks/workspace-inject.js core/hooks/claude-statusline.js ~/.claude/hooks/
# file-memory.js is in scribe/*.js: the worker, the writer and the PreToolUse hook all load it from there
```

The repo's `.claude/settings.json` calls `~/.claude/hooks/inject-learnings.sh`: it does nothing until this step is done.

`~/.claude/settings.json`: the trigger on both events (`async: true` so the session never waits), the journal injector on `SessionStart` (global: silent outside Durcir projects):

```json
"SessionStart": [{ "hooks": [{ "type": "command", "command": "bash ~/.claude/hooks/inject-journal.sh", "timeout": 75 },
                              { "type": "command", "command": "bash ~/.claude/hooks/inject-learnings.sh --facts" }] },
                 { "matcher": "compact",
                   "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/workspace-inject.js --reset", "timeout": 5 }] }],
"Stop":         [{ "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/scribe/scribe-trigger.js", "timeout": 10, "async": true },
                              { "type": "command", "command": "node ~/.claude/hooks/scribe/scribe-trigger.js --inbox", "timeout": 10 }] }],
"SessionEnd":   [{ "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/scribe/scribe-trigger.js", "timeout": 10, "async": true }] }],
"PreToolUse":   [{ "matcher": "Read|Edit|MultiEdit|Write|NotebookEdit",
                   "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/scribe/file-memory.js", "timeout": 5 },
                             { "type": "command", "command": "node ~/.claude/hooks/workspace-inject.js", "timeout": 5 }] }]
```

The `workspace-inject.js` entries move each workspace's rules from the session start to the moment the session enters that workspace (`inject-learnings.sh` sees the registration and switches to one index line per workspace). Leave them out and every workspace's rules keep coming at session start.

The `PreToolUse` entry is the file memory: synchronous (its output must reach the turn), about 0.1 s per call, nothing printed when the file has no history. Once installed, give the existing journals their `- Files:` lines: `node ~/.claude/hooks/scribe/file-memory.js --backfill <root>…` (dry run, one report line per project), then the same with `--apply`. Only blocks whose transcript is still in `~/.claude/projects` can be filled (`cleanupPeriodDays`); older blocks are still found by name.

The second `Stop` entry (`--inbox`, synchronous, optional) makes the review automatic: when a project's inbox reaches 5 items, or its oldest item has waited 3 days, the hook holds the turn once per session and the session drains the inbox itself — a background subagent follows `/memorise`, decides from reading, and the owner is asked only about what it could not settle and about fixes to apply. Attended sessions only (`CLAUDE_CODE_SESSION_ATTENDED=1`); without that entry `/memorise` stays a manual command.

On Windows use the full `node.exe` path (and a hidden-console launcher if the Stop hook flashes a window).

## Environment (all optional, `env` block of `settings.json`)

| Variable | Default | Meaning |
|----------|---------|---------|
| `SCRIBE_ROOTS` | unset = every Durcir project | `;`-separated folders whose projects are watched |
| `SCRIBE_MODEL` | `claude-sonnet-5-5` | model for the one call per run (pinned; the served model is logged in `usage.jsonl`). Prompt caching is off for that call (`DISABLE_PROMPT_CACHING=1`): a single-turn call never reads it back |
| `SCRIBE_FALLBACK_MODEL` | `claude-sonnet-5` | one retry when the main model refuses or answers without usable JSON (logged `fallback: true` in `usage.jsonl`); empty = no retry |
| `SCRIBE_SETTLE_MS` | 60 000 | how long `inject-journal.sh` waits at SessionStart for the worker to read an ended session (keep the hook's `timeout` above it) |
| `SCRIBE_DAILY_TOKENS` | 4 000 000 | machine-wide daily cap, all projects |
| `SCRIBE_SESSION_TOKENS` | 600 000 | per-session cap; raise one session by writing a number into `~/.claude/scribe/<slug>/budget-<session_id>` |
| `MAX_APPLY_FAILURES` (constant) | 3 | a delta whose apply reports an error (missing destination, race) is re-sent up to 3 times, then set aside in `failed.jsonl` with an alert (replayed by `/memorise`) |
| `CANDIDATE_DAYS` / `PROPOSAL_DAYS` (constants) | 30 / 60 | expiry of an unreviewed candidate / proposal to its archive section |
| `JOURNAL_BLOCKS`, `JOURNAL_BLOCK_DID`, `JOURNAL_BLOCK_CAP`, `JOURNAL_STATE_CAP`, `JOURNAL_MAX_CHARS` | 3, 6, 1800, 500, 9000 | `inject-journal.sh` budgets (chars, whole lines only) |
| `JOURNAL_INDEX`, `JOURNAL_INDEX_CAP` | 15, 160 | older blocks listed as one index line each (0 = none), chars of summary per line |
| `JOURNAL_NOTES`, `JOURNAL_NOTES_PER`, `JOURNAL_NOTE_CAP` | 12, 4, 170 | newest notes of the project injected at start (0 = none), at most per session, chars per note |
| `MAX_NOTES` (constant) | 8 | notes the scribe may write per run |
| `FILE_MEMORY_CAP` | 2500 | chars injected by `file-memory.js` per file |
| `FILE_MEMORY_SESSION_CAP` | 20000 | chars `file-memory.js` may inject per session (and per subagent), all files together; past it, one short note |
| `MEMORY_RULES_BUDGET` | 3000 | chars of one workspace's `## Active Learnings` (ids not counted); over it a new rule waits in `## Waiting rules` |
| `MEMORY_FACTS_BUDGET` | 4500 | chars of `## Facts (current)`; over it a new or longer value waits in `## Waiting facts` (a replacement no longer than the line it replaces always fits) |
| `SCRIBE_INBOX_RETRY_MS` | 1 200 000 | delay before `--inbox` asks again when the turn it asked in did not drain |
| `SCRIBE_DISCORD_WEBHOOK` | unset | webhook URL for budget / failure alerts |
| `SCRIBE_DISCORD_ENV` | unset | alternative: a `KEY=VALUE` file holding `DISCORD_WEBHOOK_AUDIT` or `DISCORD_WEBHOOK_SESSIONS` |

Project root = the nearest folder at or above `CLAUDE_PROJECT_DIR` (the session's start folder, set by Claude Code, unaffected by `cd`) holding both `CLAUDE.md` and `DECISIONS.md`; none → the turn is ignored. State, slug and writes all use that root. A project with no `<workspace>/AGENT.md` is a light project: its rule candidates go to the root `LEARNINGS.md` (workspace `.`), no Current state is written, the journal still is.

## State (`~/.claude/scribe/<slug>/`)

`queue.jsonl` turns waiting · `cursors/<session>.json` last transcript line read · `journal.jsonl` one line per run (sessions, cursor ranges, applied, rejected) · `usage.jsonl` tokens per run · `report.txt` one-line report printed at the next Stop · `worker.lock` while a run is in progress · `memorise.lock` while `/memorise` consolidates (stale after 30 min) · `failed.jsonl` deltas set aside after 3 failed applies · `reviewed-pressure.json` the memory pressure the owner last reviewed · `inbox-<session>` / `.done` the inbox request of a session / its drain · `pending.json` memory inbox (`proposals`, `candidates`, `waiting`, `oldest`, `alert` = any pending) read by the statusline and the hub — rewritten at each worker run, deleted by `/memorise` after a review.

## Seeing where the scribe is

The question the owner asks is "can I `/clear` without losing anything?". The answer is always yes (the queue keeps the old session, the next run drains it). Three passive surfaces read the same state, none calls a model, none asks for anything:

- `claude-statusline.js` (terminal): `✍✓` up to date · `✍ N` N transcript lines not yet read · `✍⏳` running · `✉ N` items waiting for review, whenever you feel like `/memorise`.
- `tools/claude-hub/` (VS Code sidebar, for people who never open a terminal): the same badge per project, the inbox count, a "run the scribe now" button, and a click on `✉` that opens `DECISIONS.md ## Proposals`.
- Stop hook `systemMessage` (every host, VS Code included): `scribe: journal +1 block · web state updated · … · 446k tokens today` after each run.
- SessionStart (`inject-journal.sh`): "History covered up to <date>; N turn(s) queued, not yet read" — a dead or late worker is visible as a gap, never mistaken for silence.
