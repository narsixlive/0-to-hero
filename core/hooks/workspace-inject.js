#!/usr/bin/env node
// workspace-inject.js — PreToolUse hook (Read|Edit|MultiEdit|Write|NotebookEdit): a workspace's role, rules and state
// reach the session BEFORE its first action there, by mechanism.
//
// The first time a session (or a subagent) is about to touch a file inside a workspace (nearest folder above the file
// holding AGENT.md, itself directly under a folder holding CLAUDE.md), this injects, before the tool runs:
//   1. <ws>/LEARNINGS.md ## Active Learnings (legacy homes too: CONTEXT.md ## Active Learnings, ## Learnings ≤ 5),
//      provenance ids stripped (the file keeps them), plus a pointer to the rules waiting for room (over budget);
//   2. <ws>/CONTEXT.md ## Current state (the scribe's per-session blocks, newest first);
//   3. <ws>/AGENT.md minus the sections CLAUDE.md and the hooks already cover; left out when the call is the Read of
//      that AGENT.md itself (the session is reading it), the rules and the state still come.
// SessionStart carries one index line per workspace instead (inject-learnings.sh, once this hook is registered).
// Why: "read AGENT.md first" is a prose instruction followed in 0-8 % of sessions (measured 2026-11-13), and injecting
// every workspace's rules at session start outgrew the 10k hook cap on large projects (2026-12-08).
// Budget: Claude Code replaces a hook output over 10,000 chars with a file path + 2k preview. Whole parts only: AGENT.md
// sections go first (from the end), then the oldest state blocks; a rule is never cut. What is left out is named on the
// FIRST line, with the file to read.
// `--reset` (SessionStart, matcher "compact"): forgets the session's markers, so a compacted session is injected again.
// Fail-open: any error or anything unexpected exits 0 silently.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_CHARS = 9000;
const SKIP = /^## (Pre-work checklist|Invocation scope|Skill creation)/i; // restates what CLAUDE.md and the hooks already do
const MARKERS = process.env.WORKSPACE_INJECT_STATE || path.join(os.tmpdir(), 'claude-workspace-inject');
const KEEP_DAYS = 7;

const read = f => { try { return fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'); } catch { return ''; } };
const section = (t, h) => { const m = t.match(new RegExp(`^## ${h}(?: \\([^)\\n]*\\))?[ \\t]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm')); return m ? m[1] : ''; };
const bullets = s => s.split('\n').filter(l => /^-\s/.test(l));
const strip = l => l.replace(/ \[(?:toolu_|owner )[^\]]*\]/g, '');
const sessionDir = sid => path.join(MARKERS, String(sid).replace(/[^\w-]/g, '_'));

function findWorkspace(file) {
  let dir = path.dirname(file);
  for (;;) {
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    // A nested AGENT.md whose parent lacks CLAUDE.md is not a workspace: keep walking up to the real one.
    if (fs.existsSync(path.join(dir, 'AGENT.md')) && fs.existsSync(path.join(parent, 'CLAUDE.md'))) return dir;
    dir = parent;
  }
}

// The text injected for workspace `ws`, or '' when it has nothing to say. `agentRead` = the call reads AGENT.md itself.
function build(ws, agentRead) {
  const name = path.basename(ws);
  const lrn = read(path.join(ws, 'LEARNINGS.md')), ctx = read(path.join(ws, 'CONTEXT.md'));
  const rules = [...bullets(section(lrn, 'Active Learnings')), ...bullets(section(ctx, 'Active Learnings')), ...bullets(section(ctx, 'Learnings')).slice(0, 5)].map(strip);
  const waiting = bullets(section(lrn, 'Waiting rules')).length;
  const state = section(ctx, 'Current state').split('\n').filter(l => !/^\s*<!--.*-->\s*$/.test(l)).join('\n')
    .split(/\n(?=Updated: )/).map(b => b.trim()).filter(Boolean);
  const agent = agentRead ? [] : read(path.join(ws, 'AGENT.md')).split(/^(?=## )/m).filter(p => !SKIP.test(p)).map(p => p.trim()).filter(Boolean);
  if (!rules.length && !waiting && !state.length && !agent.length) return '';

  const head = `# Workspace \`${name}\` — role, rules and state\n\nYou are about to work in this workspace. Take its role, and apply its Rules, Limits and the Active Learnings below as binding constraints for every file under \`${name}/\`.${agentRead ? ` Its AGENT.md is the file being read now.` : ''}\n`;
  const pointer = waiting ? [`- (${waiting} more rule(s) approved by the owner wait for room in ${name}/LEARNINGS.md ## Waiting rules, not injected: read them before acting here)`] : [];
  const rulesPart = r => (r.length || pointer.length ? `\n## Active Learnings (${name}/LEARNINGS.md)\n${[...r, ...pointer].join('\n')}\n` : '');
  const statePart = s => (s.length ? `\n## Current state (${name}/CONTEXT.md, newest first)\n${s.join('\n\n')}\n` : '');
  const agentPart = a => (a.length ? `\n## Role (${name}/AGENT.md)\n${a.join('\n\n')}\n` : '');
  let a = agent.slice();
  const s = state.slice(), r = rules.slice();
  const WARN_ROOM = 400;   // the first line naming what was left out
  const size = () => head.length + rulesPart(r).length + statePart(s).length + agentPart(a).length + WARN_ROOM;
  // Left out first: older state blocks, then the AGENT.md sections that are not the role's core (from the end), then the
  // newest state block, then the core sections (title, Role, Rules, Limits), and the Active rules only as a last resort.
  const core = p => !p.startsWith('## ') || /^## (Role|Rules|Limits|Rôle|Règles|Limites)(?![\w-])/i.test(p);
  const dropAgent = keepCore => { for (let i = a.length - 1; i >= 0; i--) if (!keepCore || !core(a[i])) { a = a.filter((_, j) => j !== i); return true; } return false; };
  while (size() > MAX_CHARS && s.length > 1) s.pop();
  while (size() > MAX_CHARS && dropAgent(true));
  while (size() > MAX_CHARS && s.length) s.pop();
  while (size() > MAX_CHARS && dropAgent(false));
  while (size() > MAX_CHARS && r.length) r.pop();   // only with rules far over their budget
  const missing = [];
  const gone = agent.filter(p => !a.includes(p));
  if (gone.length) missing.push(`${gone.length} AGENT.md section(s) (${gone.map(p => p.split('\n')[0].replace(/^#+\s*/, '')).join(', ').slice(0, 120)}): Read ${name}/AGENT.md`);
  if (s.length < state.length) missing.push(`${state.length - s.length} older Current state block(s): Read ${name}/CONTEXT.md`);
  if (r.length < rules.length) missing.push(`${rules.length - r.length} Active rule(s): Read ${name}/LEARNINGS.md ## Active Learnings`);
  const warn = missing.length ? `# ⚠ Not injected (10k hook cap): ${missing.join('; ')}. Read them before editing here.\n\n` : '';
  return warn + head + rulesPart(r) + statePart(s) + agentPart(a);
}

function housekeeping() {
  if (Math.random() >= 0.05) return;
  try { for (const d of fs.readdirSync(MARKERS)) { const p = path.join(MARKERS, d); if (Date.now() - fs.statSync(p).mtimeMs > KEEP_DAYS * 864e5) fs.rmSync(p, { recursive: true, force: true }); } } catch {}
}

function hook(data) {
  if (process.argv.includes('--reset')) { if (data.session_id) fs.rmSync(sessionDir(data.session_id), { recursive: true, force: true }); return null; }
  const ti = data.tool_input || {};
  const fp = ti.file_path || ti.notebook_path;
  if (!fp || !data.session_id) return null;
  const file = path.resolve(data.cwd || process.cwd(), fp);
  const ws = findWorkspace(file);
  if (!ws) return null;
  const dir = sessionDir(data.session_id);
  const marker = path.join(dir, crypto.createHash('sha1').update(`${data.agent_id || ''}|${ws.toLowerCase()}`).digest('hex'));
  if (fs.existsSync(marker)) return null;
  const agentRead = data.tool_name === 'Read' && path.basename(file) === 'AGENT.md' && path.dirname(file) === ws;
  const context = build(ws, agentRead);
  if (!context) return null; // nothing injected, not marked: an empty workspace is retried on the next touch
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(marker, '');
  housekeeping();
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: context } };
}

module.exports = { build, findWorkspace };
if (require.main === module) {
  let input = '';
  const bail = setTimeout(() => process.exit(0), 3000);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', c => (input += c));
  process.stdin.on('end', () => {
    clearTimeout(bail);
    try { const o = hook(JSON.parse(input)); if (o) process.stdout.write(JSON.stringify(o)); } catch { /* fail-open */ }
  });
}
