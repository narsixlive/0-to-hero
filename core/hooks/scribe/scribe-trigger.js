#!/usr/bin/env node
// scribe-trigger.js — Stop hook (async). Queues the turn for the memory scribe and spawns the
// worker when none is running. Never blocks the session: fail-open everywhere.
// Registered a second time on Stop as `scribe-trigger.js --inbox` (synchronous): that mode only checks the
// memory inbox and, over the threshold, has the session drain it (see --inbox below).
//
// Scope: 0-to-Hero projects under SCRIBE_ROOTS only (pilot). Main agent only (no agent_id).
// Visibility: the previous worker run leaves <state>/report.txt; this hook prints it once as a
// systemMessage ("scribe: web state updated · +1 candidate") and deletes it.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

// SCRIBE_ROOTS: ';'-separated folders whose projects the scribe watches. Unset = every Durcir project.
const SCRIBE_ROOTS = (process.env.SCRIBE_ROOTS || '').split(';').filter(Boolean)
  .map(r => path.resolve(r).toLowerCase());
const STATE_ROOT = path.join(os.homedir(), '.claude', 'scribe');
const MIN_GAP_MS = 5 * 60 * 1000;   // batch: one worker run per project per 5 min
const LOCK_STALE_MS = 10 * 60 * 1000;
const INBOX_MIN = 5, INBOX_DAYS = 3;   // --inbox fires at 5 waiting items, or when the oldest has waited 3 days
const INBOX_RETRY_MS = Number(process.env.SCRIBE_INBOX_RETRY_MS || 20 * 60 * 1000);   // a request not followed by a drain comes back after this

// State dir per project. The cwd's drive-letter case varies between hosts (D:\ vs d:\), the slug must not:
// reuse an existing dir that matches case-insensitively, else create it lowercase.
const slugify = p => {
  const raw = p.replace(/[^a-zA-Z0-9]/g, '-').replace(/^-+|-+$/g, '');
  let existing; try { existing = fs.readdirSync(STATE_ROOT).find(d => d.toLowerCase() === raw.toLowerCase()); } catch {}
  return existing || raw.toLowerCase();
};

// Project root = nearest folder at or above `dir` holding CLAUDE.md + DECISIONS.md (the Durcir opt-in marker).
// Same rule as inject-learnings.sh; root.check.js asserts both agree.
function projectRoot(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'CLAUDE.md')) && fs.existsSync(path.join(d, 'DECISIONS.md'))) return d;
    if (path.dirname(d) === d) return null;
  }
}
module.exports = { projectRoot, slugify };
if (require.main !== module) return;

let input = '';
const t = setTimeout(() => process.exit(0), 3000);
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => (input += c));
process.stdin.on('end', () => {
  clearTimeout(t);
  try {
    const j = JSON.parse(input);
    if (j.agent_id) process.exit(0);
    if (!j.transcript_path || !j.session_id) process.exit(0);
    // Anchor on CLAUDE_PROJECT_DIR (the folder the session started in, fixed by Claude Code), not the hook's cwd:
    // a Bash `cd` drifts the cwd into sub-folders or a sibling project, and a sibling would then re-read this
    // session from line 0. The cwd fallback only serves hosts that do not set the variable.
    const cwd = projectRoot(process.env.CLAUDE_PROJECT_DIR || j.cwd || process.cwd());
    if (!cwd) process.exit(0);
    const low = cwd.toLowerCase();
    if (SCRIBE_ROOTS.length && !SCRIBE_ROOTS.some(r => low === r || low.startsWith(r + path.sep))) process.exit(0);

    const slug = slugify(cwd);
    const dir = path.join(STATE_ROOT, slug);
    fs.mkdirSync(dir, { recursive: true });

    // --inbox: the second Stop registration, synchronous (an async hook cannot hold the turn). When the memory
    // inbox is over the threshold, or the memory is saturated (a section at 80 % of its budget, an entry waiting for
    // room, a delta the scribe failed to apply), the session drains it itself. Attended sessions only (a headless run
    // has no owner to answer a question), never from a turn a Stop hook already continued. The request comes back until
    // a drain ends (`--reviewed` writes inbox-<session>.done); a request the session skipped (it was asking the owner
    // something) is repeated after INBOX_RETRY_MS. Saturation already reviewed by the owner asks again only once it changed.
    if (process.argv.includes('--inbox')) {
      if (j.hook_event_name !== 'Stop' || j.stop_hook_active || process.env.CLAUDE_CODE_SESSION_ATTENDED !== '1') process.exit(0);
      const sid = String(j.session_id).replace(/[^\w-]/g, '_');
      const mark = path.join(dir, `inbox-${sid}`);
      if (fs.existsSync(`${mark}.done`)) process.exit(0);
      try { if (Date.now() - fs.statSync(mark).mtimeMs < INBOX_RETRY_MS) process.exit(0); } catch {}
      // Counted fresh from the memory files, never from pending.json: that snapshot is only rewritten after a
      // worker model call, so a drain that ends in "do nothing" would leave it stale and block every later session.
      const wss = fs.readdirSync(cwd, { withFileTypes: true }).filter(d => d.isDirectory() && fs.existsSync(path.join(cwd, d.name, 'AGENT.md'))).map(d => d.name);
      const writer = require('./scribe-writer.js');
      const p = writer.countPending(cwd, wss);
      p.total = p.proposals + p.candidates;
      const age = p.oldest ? Math.floor((Date.now() - Date.parse(p.oldest)) / 86400000) : 0;
      const pr = writer.pressure(cwd, wss);
      let reviewed = ''; try { reviewed = fs.readFileSync(path.join(dir, 'reviewed-pressure.json'), 'utf8'); } catch {}
      const saturated = pr.items.length > 0 && pr.signature !== reviewed;
      let failed = 0; try { failed = fs.readFileSync(path.join(dir, 'failed.jsonl'), 'utf8').split('\n').filter(Boolean).length; } catch {}
      if (!(p.total >= INBOX_MIN || (p.total > 0 && age >= INBOX_DAYS) || saturated || failed)) process.exit(0);
      fs.writeFileSync(mark, '');
      const what = [p.total ? `${p.total} item(s) waiting (oldest ${age} d)` : '', saturated ? `memory near or over budget: ${pr.items.map(i => `${i.kind === 'facts' ? 'Facts' : `${i.where} rules`} ${i.chars}/${i.budget} chars${i.waiting ? `, ${i.waiting} waiting for room` : ''}`).join('; ')}` : '', failed ? `${failed} scribe delta(s) that failed to apply` : ''].filter(Boolean).join(' · ');
      process.stdout.write(JSON.stringify({ decision: 'block', reason:
        `Memory inbox: ${what}, in ${cwd}. Drain it before stopping, without asking the owner to type anything. ` +
        `If your last message asked the owner something, or left their request unfinished, do nothing and stop: that comes first, and this request comes back later. ` +
        `Otherwise launch ONE background subagent briefed to follow ~/.claude/commands/memorise.md for the project root ${cwd}, with two changes: it asks no question and applies no fix. ` +
        `It applies every decision it can reach from reading (consolidation included: exact duplicates only), and returns (a) one line per decision, (b) the items it could not settle (consolidation proposals included), (c) the fixes it would apply (file, size of the change). ` +
        `Each (b) and (c) item carries the four fields of memorise.md "Asking the owner": where it comes from, what changes, its advice, why it hesitates. ` +
        `Tell the owner in one line that the memory inbox is being processed, then end your turn. When the subagent reports: print (a) in a few lines; ` +
        `if (b) or (c) is not empty, ask ONE AskUserQuestion written as memorise.md "Asking the owner" says (4 questions at most, the rest kept for next time) and apply the answer as memorise.md says; ` +
        `then run \`node "${path.join(__dirname, 'scribe-writer.js')}" --reviewed "${cwd}" ${sid}\`.` }));
      process.exit(0);
    }

    // --settle: called by inject-journal.sh at SessionStart, before it reads JOURNAL.md. After /clear the old session's
    // end is still in the queue (SessionEnd queued it with flush) or being read by a worker (30-90 s): without a wait the
    // new session starts without it. Launch the worker if none runs, wait until no ended session of another id is left
    // and no worker runs, at most SCRIBE_SETTLE_MS. A queue that comes back unchanged (budget held, failing delta) ends
    // the wait: the coverage line then says what is still queued.
    if (process.argv.includes('--settle')) {
      const SETTLE_MS = Number(process.env.SCRIBE_SETTLE_MS || 60_000);
      const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      const lock = path.join(dir, 'worker.lock'), qf = path.join(dir, 'queue.jsonl');
      const running = () => { try { return Date.now() - fs.statSync(lock).mtimeMs < LOCK_STALE_MS; } catch { return false; } };
      const ended = () => { try { return fs.readFileSync(qf, 'utf8').split('\n').filter(l => { try { const e = JSON.parse(l); return e.flush && e.session_id !== j.session_id; } catch { return false; } }).join('\n'); } catch { return ''; } };
      const t0 = Date.now(), left = () => Date.now() - t0 < SETTLE_MS;
      // SessionEnd hooks run async: after /clear the old session's entry may land a moment after this hook starts.
      while (j.source === 'clear' && Date.now() - t0 < 3000 && !running() && !ended()) sleep(250);
      let seen = null;
      for (let launches = 0; left();) {
        if (running()) { sleep(500); continue; }
        const pend = ended();
        if (!pend || pend === seen || launches >= 3) break;
        seen = pend; launches++;
        spawn(process.execPath, [path.join(__dirname, 'scribe-worker.js'), slug], { detached: true, stdio: 'ignore', windowsHide: true, cwd }).unref();
        for (const t1 = Date.now(); !running() && ended() === pend && Date.now() - t1 < 5000 && left();) sleep(200);
      }
      process.exit(0);
    }

    // 1. queue this turn (SessionEnd = flush: the worker processes the session's delta now,
    //    whatever its size, and the batch gap does not apply)
    //    headless = nobody attends the session (a scheduled `claude -p` routine): the worker shrinks a run that found nothing.
    const flush = j.hook_event_name === 'SessionEnd';
    fs.appendFileSync(path.join(dir, 'queue.jsonl'), JSON.stringify({
      session_id: j.session_id, transcript_path: j.transcript_path, cwd, from: process.env.CLAUDE_PROJECT_DIR ? 'project_dir' : 'cwd', ts: Date.now(), flush,
      ...(process.env.CLAUDE_CODE_SESSION_ATTENDED !== '1' ? { headless: true } : {}),
    }) + '\n');

    // 2. surface the previous run's report, once
    let msg = '';
    const report = path.join(dir, 'report.txt');
    if (fs.existsSync(report)) {
      try { msg = fs.readFileSync(report, 'utf8').trim(); fs.unlinkSync(report); } catch { /* keep going */ }
    }

    // 3. spawn the worker if none runs and the batch gap has passed
    const lock = path.join(dir, 'worker.lock');
    const last = path.join(dir, 'last-run');
    let locked = false;
    try { locked = Date.now() - fs.statSync(lock).mtimeMs < LOCK_STALE_MS; } catch { locked = false; }
    let recent = false;
    try { recent = Date.now() - fs.statSync(last).mtimeMs < MIN_GAP_MS; } catch { recent = false; }
    const launch = (s, wd) => { const child = spawn(process.execPath, [path.join(__dirname, 'scribe-worker.js'), s], { detached: true, stdio: 'ignore', windowsHide: true, cwd: wd }); child.unref(); };
    if (!locked && (!recent || flush)) launch(slug, cwd);

    // 4. catch-up: another project whose queue has waited longer than the worker's max wait and
    //    has no running worker gets its worker launched too (its own session may never Stop again).
    //    A taken queue left by a crashed run (queue.<pid>.processing) counts too: the worker folds it in.
    try {
      for (const other of fs.readdirSync(STATE_ROOT)) {
        if (other === slug) continue;
        const od = path.join(STATE_ROOT, other);
        let qs = []; try { qs = fs.readdirSync(od).filter(f => f === 'queue.jsonl' || /^queue\.\d+\.processing$/.test(f)).map(f => path.join(od, f)); } catch { continue; }
        let age = Infinity; for (const f of qs) try { age = Math.min(age, Date.now() - fs.statSync(f).mtimeMs); } catch {}
        if (!qs.length || age === Infinity) continue;
        let olocked = false; try { olocked = Date.now() - fs.statSync(path.join(od, 'worker.lock')).mtimeMs < LOCK_STALE_MS; } catch {}
        if (age > 20 * 60 * 1000 && !olocked) {
          let ocwd = null;
          for (const f of qs) { if (ocwd) break; try { ocwd = JSON.parse(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)[0]).cwd; } catch {} }
          if (ocwd && fs.existsSync(ocwd)) launch(other, ocwd);
        }
      }
    } catch { /* fail-open */ }

    if (msg) process.stdout.write(JSON.stringify({ systemMessage: msg }));
  } catch {
    process.exit(0);
  }
});
