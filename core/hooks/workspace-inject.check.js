#!/usr/bin/env node
// workspace-inject.check.js — run: node core/hooks/workspace-inject.check.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-inject check-'));   // a space in the path on purpose
const proj = path.join(tmp, 'my proj');
const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true }); fs.writeFileSync(path.join(proj, rel), text); };
w('CLAUDE.md', '# proj\n');
w('docs/x.md', 'x');
w('web/code_next/a.ts', 'x');
w('web/AGENT.md', '# Web — Engineer\r\n\r\n## Pre-work checklist\r\n1. boilerplate\r\n\r\n## Role\r\nBuild the app.\r\n\r\n## Rules\r\n- NEVER leak emails\r\n');   // CRLF
w('web/LEARNINGS.md', '# web/ — Learnings\n\n## Active Learnings\n<!-- c -->\n- ALWAYS run the tests (why) (owner 2026-12-01: « lance les tests ») [toolu_abc] [owner 2026-12-02]\n\n## Waiting rules (over budget)\n- NEVER do the waiting thing (why) (owner 2026-12-03: « non »)\n\n## Candidates\n- NEVER a candidate (2026-12-01) [toolu_c]\n');
w('web/CONTEXT.md', '# web\n\n## Current state\n\nUpdated: 2026-12-07 (scribe, session aaaa). newest state\n\nUpdated: 2026-12-05 (scribe, session bbbb). older state\n\n## Thread\n- not this\n');

const run = (file, session = 's1', tool = 'Edit', extra = {}, args = []) => {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'workspace-inject.js'), ...args], {
    input: JSON.stringify({ session_id: session, cwd: proj, tool_name: tool, tool_input: { file_path: file }, ...extra }),
    env: { ...process.env, WORKSPACE_INJECT_STATE: path.join(tmp, 'state') },
    encoding: 'utf8',
  });
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
};
const ctx = (...a) => (run(...a) || {}).additionalContext || '';

const firstOut = run(path.join(proj, 'web', 'code_next', 'a.ts'));
assert.strictEqual(firstOut.hookEventName, 'PreToolUse', 'injected before the tool runs');
const first = firstOut.additionalContext;
assert(first.includes('NEVER leak emails') && first.includes('Build the app.'), 'role and AGENT.md rules (CRLF file)');
assert(first.includes('- ALWAYS run the tests (why) (owner 2026-12-01: « lance les tests »)\n') && !first.includes('toolu_') && !first.includes('[owner 2026'), 'Active rule whole, provenance ids stripped');
assert(first.includes('1 more rule(s) approved by the owner wait for room') && !first.includes('the waiting thing') && !first.includes('a candidate'), 'waiting rules: a pointer, not injected; candidates never');
assert(first.indexOf('newest state') < first.indexOf('older state') && !first.includes('not this'), 'Current state blocks, newest first, Thread left out');
assert(!first.includes('boilerplate'), 'pre-work checklist is stripped');
assert.strictEqual(ctx('web/code_next/a.ts'), '', 'second touch in the same session is silent (relative path too)');
assert(ctx(path.join(proj, 'web', 'code_next', 'a.ts'), 's2').includes('NEVER leak emails'), 'a new session is injected again');
assert.strictEqual(ctx(path.join(proj, 'docs', 'x.md'), 's3'), '', 'a support folder injects nothing');

// Reading AGENT.md itself: rules and state still come (the old hook marked it seen and injected nothing), role left out.
const agentRead = ctx(path.join(proj, 'web', 'AGENT.md'), 's4', 'Read');
assert(agentRead.includes('ALWAYS run the tests') && agentRead.includes('newest state') && !agentRead.includes('Build the app.') && agentRead.includes('AGENT.md is the file being read now'), 'AGENT.md read: rules + state, not the role: ' + agentRead);
assert.strictEqual(ctx(path.join(proj, 'web', 'code_next', 'a.ts'), 's4'), '', '...and counts as seen');

// /compact: SessionStart(compact) --reset forgets the session, the next touch injects again.
assert.strictEqual(run('', 's4', 'x', { hook_event_name: 'SessionStart', source: 'compact' }, ['--reset']), null, 'reset prints nothing');
assert(ctx(path.join(proj, 'web', 'code_next', 'a.ts'), 's4').includes('ALWAYS run the tests'), 'after compact: injected again');

// A subagent has its own context: injected on its own first touch, even after the main session's.
assert(ctx(path.join(proj, 'web', 'code_next', 'a.ts'), 's4', 'Edit', { agent_id: 'sub1' }).includes('ALWAYS run the tests'), 'subagent injected');
assert.strictEqual(ctx(path.join(proj, 'web', 'code_next', 'a.ts'), 's4', 'Edit', { agent_id: 'sub1' }), '', 'subagent once');

// A nested AGENT.md (its parent has no CLAUDE.md) does not hide the real workspace above it.
w('web/code_next/AGENT.md', '# nested\n');
assert(ctx(path.join(proj, 'web', 'code_next', 'a.ts'), 's6').startsWith('# Workspace `web`'), 'nested AGENT.md: walks up to web');
fs.rmSync(path.join(proj, 'web', 'code_next', 'AGENT.md'));

// An empty workspace injects nothing and is not marked seen.
w('api/AGENT.md', '## Pre-work checklist\n1. x\n');
assert.strictEqual(ctx(path.join(proj, 'api', 'b.ts'), 's7'), '', 'empty body: nothing injected');
w('api/AGENT.md', '## Rules\n- NEVER drop tables\n');
assert.ok(ctx(path.join(proj, 'api', 'b.ts'), 's7').endsWith('## Rules\n- NEVER drop tables\n'), 'same session, body now filled: injected');
// Legacy rules home: CONTEXT.md ## Active Learnings.
w('legacy/AGENT.md', '## Role\nr\n'); w('legacy/CONTEXT.md', '## Active Learnings\n- NEVER legacy thing\n\n## Current state\n');
assert(ctx(path.join(proj, 'legacy', 'z.ts'), 's7').includes('- NEVER legacy thing'), 'legacy CONTEXT.md rules');

// Over the cap: older state, then the secondary AGENT.md sections go first, named on the FIRST line; Role / Rules /
// Limits and the newest state stay; every Active rule stays whole.
const rules = Array.from({ length: 12 }, (_, i) => `- ALWAYS rule number ${i} ${'r'.repeat(230)} (why)`);
w('web/LEARNINGS.md', `## Active Learnings\n${rules.join('\n')}\n`);
w('web/AGENT.md', '# Web\n\n## Role\nBuild it.\n\n## Capabilities\n' + 'can do things\n'.repeat(400) + '\n## Rules\n- NEVER role rule\n\n## Limits\nno prod\n');
const mid = ctx(path.join(proj, 'web', 'code_next', 'a.ts'), 's8');
assert(mid.length < 10000, 'under the 10k cap: ' + mid.length);
assert(/^# ⚠ Not injected \(10k hook cap\): 1 AGENT\.md section\(s\) \(Capabilities\): Read web\/AGENT\.md; 1 older Current state block\(s\)/.test(mid), 'secondary section and older state named first: ' + mid.slice(0, 200));
assert(mid.includes('- NEVER role rule') && mid.includes('no prod') && mid.includes('Build it.') && mid.includes('newest state') && !mid.includes('older state'), 'core role sections and newest state kept');
assert(rules.every(r => mid.includes(r + '\n')), 'every rule whole');
w('web/AGENT.md', '# Web\n\n## Role\n' + 'role text\n'.repeat(300) + '\n## Rules\n' + '- ALWAYS x\n'.repeat(400) + '\n## Limits\nnone\n');
const big = ctx(path.join(proj, 'web', 'code_next', 'a.ts'), 's5');
assert(big.length < 10000, 'under the 10k cap: ' + big.length);
assert(/^# ⚠ Not injected \(10k hook cap\): \d+ AGENT\.md section\(s\) \([^)]*Limits[^)]*\): Read web\/AGENT\.md/.test(big), 'core sections too, still named first: ' + big.slice(0, 200));
assert(rules.every(r => big.includes(r + '\n')), 'every rule whole, even then');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('workspace-inject: 26 checks ok');
