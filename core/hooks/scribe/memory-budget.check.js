#!/usr/bin/env node
// node memory-budget.check.js — budgets at write time, waiting entries, consolidation hygiene, inbox pressure, the
// /memorise lock and the failed-delta replay. Synthetic projects + HOME in a temp dir (with a space), no model call.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const W = require('./scribe-writer.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'budget check-'));
const home = path.join(tmp, 'home');
const proj = path.join(tmp, 'my proj');
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CODE_SESSION_ATTENDED: '1', SCRIBE_CLAUDE_BIN: path.join(tmp, 'no-claude') };
delete env.SCRIBE_ROOTS; delete env.MEMORY_RULES_BUDGET; delete env.MEMORY_FACTS_BUDGET; delete env.SCRIBE_DISCORD_WEBHOOK; delete env.SCRIBE_DISCORD_ENV;
const today = new Date().toISOString().slice(0, 10);
const P = (...p) => path.join(proj, ...p);
const rd = (...p) => fs.readFileSync(P(...p), 'utf8');
const sec = (t, h) => (W.sectionBody(t.replace(/\r\n/g, '\n'), h) || '').split('\n').filter(l => l.startsWith('- '));
const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'scribe-writer.js'), ...args], { env, encoding: 'utf8' });
const injected = l => l.replace(/ \[(?:toolu_|owner )[^\]]*\]/g, '');
const RB = W.RULES_BUDGET, FB = W.FACTS_BUDGET;

fs.mkdirSync(P('web'), { recursive: true });
fs.writeFileSync(P('CLAUDE.md'), '# p\n');
fs.writeFileSync(P('web', 'AGENT.md'), '# web\n');
const learnings = (active, eol = '\n') => fs.writeFileSync(P('web', 'LEARNINGS.md'), ['# web/ — Learnings', '', '## Active Learnings', '<!-- c -->', ...active, '', '## Candidates', '', '## Archived Learnings', ''].join(eol));
const decisions = facts => fs.writeFileSync(P('DECISIONS.md'), ['# D', '', '## Facts (current)', '<!-- f -->', ...facts, '', '## Proposals', '', '## Ledger (facts of record)', '- 2026-01-01 — first', '', '## ADR archive', ''].join('\n'));
// A filler rule of exactly n injected chars (one word: never "similar" to a real rule).
const filler = n => `- ALWAYS ${'f'.repeat(n - 9)}`;
decisions([]);

// 1. The scribe's owner-correction path: just under / at / over the workspace budget.
const scribeRule = (rule, quote) => W.apply(proj, { candidates: [{ workspace: 'web', rule, incident: 'toolu_x1', owner_correction: quote }] });
const scribeLine = (rule, quote) => `- ${rule} (owner ${today}: « ${quote} »)`;
for (const [delta, where] of [[-1, 'ACTIVE'], [0, 'ACTIVE'], [1, 'WAITING']]) {
  const rule = 'NEVER deploy on friday evening (risk)', quote = 'non, jamais le vendredi';
  learnings([filler(RB - 1 - scribeLine(rule, quote).length + delta)]);
  const done = scribeRule(rule, quote);
  assert(done.some(d => d.includes(where)), `scribe at budget${delta >= 0 ? '+' : ''}${delta}: ${where}: ${done}`);
  const t = rd('web', 'LEARNINGS.md');
  assert.strictEqual(sec(t, where === 'ACTIVE' ? 'Active Learnings' : 'Waiting rules').filter(l => l.includes('friday')).length, 1, 'rule whole in its place: ' + t);
  if (where === 'ACTIVE') assert(W.sectionBody(t, 'Active Learnings').length && sec(t, 'Active Learnings').map(injected).join('\n').length === RB + delta, 'counted on the injected form');
  else assert(t.indexOf('## Waiting rules') < t.indexOf('## Candidates') && sec(t, 'Active Learnings').length === 1, 'waiting section above Candidates, Active untouched');
}
// The waiting rule survives a later scribe run (session end) and moves up as soon as room is made.
W.apply(proj, { summary: { did: ['session end'] } }, ['endsess1']);
assert.strictEqual(sec(rd('web', 'LEARNINGS.md'), 'Waiting rules').length, 1, 'waiting rule survives a session end');
assert.deepStrictEqual(W.expire(proj, ['web']), [], 'still no room: stays waiting');
learnings([filler(100)]);
fs.appendFileSync(P('web', 'LEARNINGS.md'), `\n## Waiting rules (over budget)\n${scribeLine('NEVER deploy on friday evening (risk)', 'non')} [toolu_x1]\n`);
assert.deepStrictEqual(W.expire(proj, ['web']), ['web 1 waiting rule(s) now Active'], 'room made: moved up');
assert(sec(rd('web', 'LEARNINGS.md'), 'Active Learnings').some(l => l.includes('friday') && l.includes('[toolu_x1]')) && !sec(rd('web', 'LEARNINGS.md'), 'Waiting rules').length, 'moved whole, ids kept');

// 2. The CLI (the session's own correction, /memorise): same three cases, CRLF kept, duplicates refused.
const line = '- ALWAYS write the changelog entry first (owners read it) (owner 2026-12-08: « le changelog d abord »)';
for (const [delta, expect] of [[-1, /written to web\/LEARNINGS.md ## Active Learnings/], [0, /written to web/], [1, /over its rule budget .* ## Waiting rules/]]) {
  learnings([filler(RB - 1 - line.length + delta)], '\r\n');
  const r = cli('--add-rule', P('web', 'deep'), 'web', line);   // any folder inside the project
  assert(r.status === 0 && expect.test(r.stdout), `cli at budget${delta}: ${r.stdout}${r.stderr}`);
  assert(!/[^\r]\n/.test(rd('web', 'LEARNINGS.md')), 'CRLF kept');
}
assert(/already there/.test(cli('--add-rule', proj, 'web', line).stdout), 'same rule again: refused (waiting counts)');
assert.strictEqual(cli('--add-rule', proj, 'nope', line).status, 1, 'unknown workspace refused');
assert.strictEqual(cli('--add-rule', proj, '../x', line).status, 1, 'traversal refused');
assert.strictEqual(cli('--add-rule', proj, 'web', 'maybe do things').status, 1, 'not ALWAYS/NEVER: refused');
const viaStdin = spawnSync(process.execPath, [path.join(__dirname, 'scribe-writer.js'), '--add-rule', proj, '.', '-'], { env, encoding: 'utf8', input: '' });
assert.strictEqual(viaStdin.status, 1, 'empty stdin refused');
const rootRule = spawnSync(process.execPath, [path.join(__dirname, 'scribe-writer.js'), '--add-rule', proj, '.'], { env, encoding: 'utf8', input: "- NEVER push on Friday (it's risky) (owner 2026-12-08: « pas le vendredi »)\n" });
assert(/written to/.test(rootRule.stdout) && sec(rd('LEARNINGS.md'), 'Active Learnings').length === 1, 'light project root via stdin, quote with an apostrophe: ' + rootRule.stdout);

// 3. Facts: scribe owner fact and CLI, under / at / over; a shorter replacement always fits; one waiting line per key.
const fline = (k, v) => `- **${k}**: ${v} (since ${today})`;
const ffill = n => `- **Filler**: ${'v'.repeat(n - 14)}`;
for (const [delta, want] of [[-1, 'written'], [0, 'written'], [1, 'WAITING']]) {
  decisions([ffill(FB - 1 - fline('Domain', 'example.org').length + delta)]);
  const done = W.apply(proj, { facts: [{ date: today, key: 'Domain', value: 'example.org', evidence: 'owner said: le domaine est example.org' }] });
  assert(done.some(d => d.includes(want)), `owner fact at budget${delta}: ${done}`);
  const t = rd('DECISIONS.md');
  assert.strictEqual([...sec(t, 'Facts'), ...sec(t, 'Waiting facts')].filter(l => l.includes('example.org')).length, 1, 'one line, whole: ' + t);
  if (want === 'WAITING') assert(sec(t, 'Proposals archive').some(l => l.includes('(waiting ')) && t.indexOf('## Waiting facts') < t.indexOf('## Proposals\n'), 'traced as waiting, section above Proposals');
}
decisions([ffill(FB - 60), fline('Host', 'a-rather-long-host-name.example.org')]);
assert(/written to ## Facts .*was: a-rather-long/.test(cli('--add-fact', proj, fline('Host', 'short.example')).stdout), 'shorter replacement fits over budget');
assert(/Waiting facts/.test(cli('--add-fact', proj, fline('Host', 'a-much-much-longer-host-name.example.org')).stdout), 'longer replacement over budget waits');
cli('--add-fact', proj, fline('Host', 'an-even-longer-and-newer-host-name.example.org'));
let t3 = rd('DECISIONS.md');
assert(sec(t3, 'Waiting facts').length === 1 && sec(t3, 'Waiting facts')[0].includes('even-longer') && sec(t3, 'Facts').some(l => l.includes('short.example') && l.endsWith('⚠ newer value waiting (over budget)')), 'one waiting line per key, newest wins, current line marked: ' + t3);
assert.strictEqual(cli('--add-fact', proj, 'no key here').status, 1, 'malformed fact refused');
fs.writeFileSync(P('DECISIONS.md'), t3.replace(/^- \*\*Filler\*\*: v+\n/m, ''));
assert(W.expire(proj, ['web']).includes('1 waiting fact(s) now in Facts'), 'room made: waiting fact moved up');
t3 = rd('DECISIONS.md');
assert(sec(t3, 'Facts').some(l => l === fline('Host', 'an-even-longer-and-newer-host-name.example.org')) && !sec(t3, 'Waiting facts').length && !t3.includes('newer value waiting'), 'replaced in place, mark gone: ' + t3);

// 4. expire(): exact duplicates archived (rules and facts), a dated line in Facts moved to the Ledger top; idempotent.
learnings(['- NEVER leak emails (privacy) (owner 2026-12-01: « jamais ») [toolu_a]', '- ALWAYS other rule (why) (since 2026-11-01)', '- NEVER  leak emails (privacy) (since 2026-12-05) [toolu_b]']);
decisions(['- **Envoi**: via MAILER (since 2026-11-23)', '- 2026-11-23 — Envoi déplacé vers MAILER [toolu_e]', '- **Envoi**: via MAILER (since 2026-11-24)']);
const ex = W.expire(proj, ['web']);
assert(ex.includes('web 1 duplicate rule(s) archived') && ex.includes('1 dated line(s) moved from Facts to the Ledger') && ex.includes('1 duplicate fact line(s) archived'), 'hygiene report: ' + ex);
const l4 = rd('web', 'LEARNINGS.md'), d4 = rd('DECISIONS.md');
assert(sec(l4, 'Active Learnings').length === 2 && sec(l4, 'Archived Learnings').some(l => l.includes('[toolu_b]') && l.includes('(duplicate of an Active rule')), 'later duplicate archived with its ids: ' + l4);
assert.deepStrictEqual(sec(d4, 'Ledger').slice(0, 2), ['- 2026-11-23 — Envoi déplacé vers MAILER [toolu_e]', '- 2026-01-01 — first'], 'dated line at the Ledger top');
assert(sec(d4, 'Facts').length === 1 && sec(d4, 'Proposals archive').some(l => l.includes('duplicate of a Facts line')), 'duplicate fact archived: ' + d4);
assert.deepStrictEqual(W.expire(proj, ['web']), [], 'idempotent');

// 5. Pressure and the inbox (scribe-trigger.js --inbox).
learnings([filler(Math.ceil(RB * 0.85))]);
decisions([]);
const pr = W.pressure(proj, ['web']);
assert(pr.items.length === 1 && pr.items[0].where === 'web' && pr.items[0].kind === 'rules', 'saturated workspace seen: ' + pr.signature);
const inbox = (sid, extra = {}) => spawnSync(process.execPath, [path.join(__dirname, 'scribe-trigger.js'), '--inbox'], {
  input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: 'x' }), env: { ...env, CLAUDE_PROJECT_DIR: proj, ...extra }, encoding: 'utf8' }).stdout;
const b1 = JSON.parse(inbox('s1'));
assert(b1.decision === 'block' && /near or over budget: web rules \d+\/3000 chars/.test(b1.reason) && b1.reason.includes('--reviewed'), 'saturation blocks: ' + b1.reason);
assert.strictEqual(inbox('s1'), '', 'asked, drain not done yet: silent within the retry delay');
assert(inbox('s1', { SCRIBE_INBOX_RETRY_MS: '0' }).includes('"block"'), 'request skipped (owner was being asked): repeated after the delay');
assert(/reviewed/.test(cli('--reviewed', proj, 's1').stdout), '--reviewed');
assert.strictEqual(inbox('s1', { SCRIBE_INBOX_RETRY_MS: '0' }), '', 'drain done in this session: silent');
assert.strictEqual(inbox('s2'), '', 'new session, same pressure already reviewed: silent');
cli('--add-rule', proj, 'web', '- NEVER skip the review step (owners asked) (owner 2026-12-08: « jamais sans relecture »)');
assert(inbox('s3').includes('"block"'), 'pressure changed (a new rule): asked again');
const state = path.join(home, '.claude', 'scribe', require('./scribe-trigger.js').slugify(proj));
cli('--reviewed', proj, 's3');
fs.writeFileSync(path.join(state, 'failed.jsonl'), '{"session_id":"x"}\n');
assert(/1 scribe delta\(s\) that failed/.test(inbox('s4')), 'a set-aside delta asks too');
fs.unlinkSync(path.join(state, 'failed.jsonl'));

// 6. The /memorise lock: the worker does not run while it is held; --lock waits for a running worker.
const qf = path.join(state, 'queue.jsonl');
fs.mkdirSync(path.join(state, 'cursors'), { recursive: true });
fs.writeFileSync(qf, JSON.stringify({ session_id: 'q1', transcript_path: path.join(tmp, 'none.jsonl'), cwd: proj, flush: true, ts: Date.now() }) + '\n');
assert(/locked/.test(cli('--lock', proj).stdout), '--lock');
const worker = (...a) => spawnSync(process.execPath, [path.join(__dirname, 'scribe-worker.js'), path.basename(state), ...a], { env, encoding: 'utf8' });
worker();
assert(fs.readFileSync(qf, 'utf8').includes('"q1"') && fs.readFileSync(path.join(state, 'worker.log'), 'utf8').includes('skip: /memorise holds the lock'), 'worker skipped, queue untouched');
cli('--unlock', proj);
worker();
assert(!fs.existsSync(qf) || !fs.readFileSync(qf, 'utf8').includes('"q1"'), 'unlocked: the worker drains the queue');

// 7. Failed deltas: 3 failed model calls set the delta aside in failed.jsonl; --replay-failed applies it (stubbed model).
const tr = path.join(tmp, 't.jsonl');
fs.writeFileSync(tr, JSON.stringify({ type: 'user', message: { content: 'USER: ' + 'z'.repeat(80) } }) + '\n');
for (let i = 0; i < 3; i++) { fs.writeFileSync(qf, JSON.stringify({ session_id: 'f1', transcript_path: tr, cwd: proj, flush: true, ts: Date.now() }) + '\n'); worker(); }
const failed = fs.readFileSync(path.join(state, 'failed.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
assert(failed.length === 1 && failed[0].delta.includes('zzzz') && failed[0].proposal === null && failed[0].root === proj, 'delta set aside, not dropped');
const stub = path.join(tmp, 'stub.js');
fs.writeFileSync(stub, `console.log(JSON.stringify({ result: JSON.stringify({ state: [], summary: { did: ['replayed work'], next: 'n' }, facts: [], log: [], fixes: [], candidates: [] }), usage: { input_tokens: 10, output_tokens: 1 } }));`);
const rep = spawnSync(process.execPath, [path.join(__dirname, 'scribe-worker.js'), path.basename(state), '--replay-failed'], { env: { ...env, SCRIBE_CLAUDE_BIN: stub }, encoding: 'utf8' });
assert(/applied \(journal/.test(rep.stdout) && !fs.existsSync(path.join(state, 'failed.jsonl')) && rd('JOURNAL.md').includes('- replayed work'), 'replayed into the journal, failed.jsonl gone: ' + rep.stdout + rep.stderr);
// A stored proposal is re-applied without a model call; one that still fails stays.
fs.writeFileSync(path.join(state, 'failed.jsonl'), JSON.stringify({ root: proj, session_id: 'g1', proposal: { state: [{ workspace: 'ghost', lines: ['x'], evidence: ['toolu_1'] }] } }) + '\n');
const rep2 = spawnSync(process.execPath, [path.join(__dirname, 'scribe-worker.js'), path.basename(state), '--replay-failed'], { env, encoding: 'utf8' });
assert(/still failing/.test(rep2.stdout) && fs.readFileSync(path.join(state, 'failed.jsonl'), 'utf8').includes('CONTEXT.md missing'), 'still failing: kept with its error: ' + rep2.stdout);

// 9. inject-learnings.sh: an index line per workspace once workspace-inject.js is registered; whole lines only over the cap.
const ip = path.join(tmp, 'inj proj'); fs.mkdirSync(path.join(ip, 'a'), { recursive: true });
fs.writeFileSync(path.join(ip, 'CLAUDE.md'), '# p\n- a/ workspace\n'); fs.writeFileSync(path.join(ip, 'a', 'AGENT.md'), '# a\n');
fs.writeFileSync(path.join(ip, 'LEARNINGS.md'), '## Active Learnings\n- NEVER root rule (why) [toolu_r]\n');
fs.writeFileSync(path.join(ip, 'a', 'LEARNINGS.md'), '## Active Learnings\n- ALWAYS ws rule one (why) [toolu_1]\n- NEVER ws rule two (why)\n\n## Waiting rules (over budget)\n- ALWAYS waiting one (why)\n');
const longFacts = Array.from({ length: 40 }, (_, i) => `- **Key ${i}**: ${'v'.repeat(240)} end${i}`);
fs.writeFileSync(path.join(ip, 'DECISIONS.md'), `# D\n\n## Facts (current)\n${longFacts.join('\n')}\n\n## Ledger\n- 2026-01-01 — l\n`);
const inj = (args, home2) => { const r = spawnSync('bash', [path.join(__dirname, '..', 'inject-learnings.sh'), ...args], { env: { ...env, HOME: home2, USERPROFILE: home2, CLAUDE_PROJECT_DIR: ip }, encoding: 'utf8' });
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : ''; };
const h0 = path.join(tmp, 'h0'), h1 = path.join(tmp, 'h1');
for (const [h, reg] of [[h0, ''], [h1, 'node ~/.claude/hooks/workspace-inject.js; bash ~/.claude/hooks/inject-learnings.sh --facts']]) { fs.mkdirSync(path.join(h, '.claude'), { recursive: true }); fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify({ x: reg })); }
const eager = inj([], h0);
assert(eager.includes('- ALWAYS ws rule one (why)\n') && !eager.includes('toolu_') && !eager.includes('waiting one'), 'not registered: every rule, ids stripped');
const lazy = inj([], h1);
assert(lazy.includes('- `a/`: 2 rule(s), ') && lazy.includes('of 3000 chars, 1 more waiting for room') && !lazy.includes('ws rule one') && lazy.includes('- NEVER root rule (why)\n'), 'registered: index line, root rules whole: ' + lazy);
assert(/--add-rule "[^"]*inj proj"/.test(lazy),'correction prompt points at the admission CLI with the project root');
const over = inj(['--facts'], h1);
assert(over.length < 10000 && /^# ⚠ Memory payload over the 10k-char hook cap \(\d+ chars\): \d+ line\(s\) not injected, from: Facts \(current\)/.test(over), 'over the cap: named first: ' + over.slice(0, 160));
assert(over.split('\n').filter(l => l.startsWith('- **Key')).every(l => longFacts.includes(l)), 'no line cut mid-way');

// 8. Catch-up: a project with only a taken queue (queue.<pid>.processing) left by a crash gets its worker relaunched.
const other = path.join(tmp, 'other proj'); fs.mkdirSync(other); fs.writeFileSync(path.join(other, 'CLAUDE.md'), ''); fs.writeFileSync(path.join(other, 'DECISIONS.md'), '');
const ost = path.join(home, '.claude', 'scribe', require('./scribe-trigger.js').slugify(other)); fs.mkdirSync(path.join(ost, 'cursors'), { recursive: true });
const orphan = path.join(ost, 'queue.4242.processing');
fs.writeFileSync(orphan, JSON.stringify({ session_id: 'o1', transcript_path: path.join(tmp, 'none.jsonl'), cwd: other, flush: true, ts: 0 }) + '\n');
const old = new Date(Date.now() - 60 * 60 * 1000); fs.utimesSync(orphan, old, old);
spawnSync(process.execPath, [path.join(__dirname, 'scribe-trigger.js')], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'c1', transcript_path: tr }), env: { ...env, CLAUDE_PROJECT_DIR: proj }, encoding: 'utf8' });

(async () => {
  for (let i = 0; i < 50 && fs.existsSync(orphan); i++) await new Promise(r => setTimeout(r, 200));
  assert(!fs.existsSync(orphan), 'orphan .processing folded in by the relaunched worker');
  // --lock waits for a running worker, then takes the lock.
  fs.writeFileSync(path.join(state, 'worker.lock'), '1');
  const t0 = Date.now();
  const p = spawn(process.execPath, [path.join(__dirname, 'scribe-writer.js'), '--lock', proj], { env });
  let out = ''; p.stdout.on('data', d => (out += d));
  setTimeout(() => fs.unlinkSync(path.join(state, 'worker.lock')), 1500);
  await new Promise(r => p.on('close', r));
  assert(out.includes('locked') && Date.now() - t0 >= 1400, '--lock waited for the worker: ' + out);
  cli('--unlock', proj);
  for (let i = 0; i < 20; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise(r => setTimeout(r, 250)); } }
  console.log('memory-budget.check: ok');
})().catch(e => { console.error(e); process.exit(1); });
