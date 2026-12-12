import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { parseArgs, requireValues, readTasks, checkExitCode, admitExitCode } from '../src/cli.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = (...args) => spawnSync(process.execPath, ['src/cli.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
const ex = (name) => path.join('examples', name);

// ── 参数解析 ──────────────────────────────────────────────────────────────

test('parseArgs: --key value / --key=value / 布尔开关', () => {
  const a = parseArgs(['check', '--tasks', 'x.jsonl', '--top=2', '--json']);
  assert.deepEqual(a._, ['check']);
  assert.equal(a.tasks, 'x.jsonl');
  assert.equal(a.top, '2');
  assert.equal(a.json, true);
});

test('parseArgs: 重复的同名参数聚成数组，不然后者覆盖前者', () => {
  const a = parseArgs(['--x', '1', '--x', '2', '--x', '3']);
  assert.deepEqual(a.x, ['1', '2', '3']);
});

test('parseArgs: -- 之后全是位置参数', () => {
  const a = parseArgs(['check', '--', '--tasks', 'x']);
  assert.deepEqual(a._, ['check', '--tasks', 'x']);
  assert.equal(a.tasks, undefined);
});

test('requireValues: 数值参数给了值但不合法时报错', () => {
  assert.throws(() => requireValues({ top: true }), /--top 需要一个值/);
  assert.throws(() => requireValues({ top: ['1', '2'] }), /--top 只能给一次/);
  assert.doesNotThrow(() => requireValues({ top: '2' }));
});

// ── 退出码函数 ────────────────────────────────────────────────────────────

test('checkExitCode: 空输入是 3（真空通过不是通过）', () => {
  assert.equal(checkExitCode({ n: 0, feasible: true }), 3);
  assert.equal(checkExitCode({ n: 3, feasible: true }), 0);
  assert.equal(checkExitCode({ n: 3, feasible: false }), 1);
});

test('admitExitCode: 没有候选也是 3', () => {
  assert.equal(admitExitCode({ n: 0, rejected: 0 }), 3);
  assert.equal(admitExitCode({ n: 5, rejected: 0 }), 0);
  assert.equal(admitExitCode({ n: 5, rejected: 1 }), 1);
});

// ── 输入读取 ──────────────────────────────────────────────────────────────

test('readTasks: JSONL 一行一条，坏行只计数不抛错', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qs-'));
  const f = path.join(dir, 't.jsonl');
  writeFileSync(f, '{"id":"a","deadline":1}\n不是 json\n{"id":"b","deadline":2}\n');
  const r = readTasks(f);
  assert.equal(r.raw.length, 2);
  assert.equal(r.malformed, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('readTasks: 顶层数组也接受', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qs-'));
  const f = path.join(dir, 't.json');
  writeFileSync(f, '[{"id":"a","deadline":1}]');
  assert.equal(readTasks(f).raw.length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('readTasks: 空文件 → 0 条，交给退出码 3 处理', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qs-'));
  const f = path.join(dir, 'empty.jsonl');
  writeFileSync(f, '\n\n');
  assert.deepEqual(readTasks(f), { raw: [], malformed: 0 });
  rmSync(dir, { recursive: true, force: true });
});

// ── 端到端 ────────────────────────────────────────────────────────────────

test('端到端 check: 排得下 → 0，且输出含"排得下"', () => {
  const r = cli('check', '--tasks', ex('tasks.fits.jsonl'), '--capacity', ex('capacity.json'));
  assert.equal(r.status, 0);
  assert.match(r.stdout, /结论\s+: 排得下/);
});

test('端到端 check: 排不下 → 1，且同时给出区间证据与删除建议', () => {
  const r = cli('check', '--tasks', ex('tasks.overflow.jsonl'), '--capacity', ex('capacity.json'));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /区间挤压/);
  assert.match(r.stdout, /冲突集/);
  assert.match(r.stdout, /建议删除（删掉这 3 条/);
});

test('端到端 check --json: 结论与退出码都在结构化输出里', () => {
  const r = cli('check', '--tasks', ex('tasks.overflow.jsonl'), '--capacity', ex('capacity.json'), '--json');
  assert.equal(r.status, 1);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, false);
  assert.equal(j.exitCode, 1);
  assert.equal(j.feasible, false);
  assert.equal(j.slotOk, false);
  assert.equal(j.budgetOk, true);
  assert.deepEqual(j.removal.map((x) => x.id), ['t3', 't4', 't5']);
  assert.equal(j.conflictSet.length, 4);
  // 区间证据必须是结构化的，不能只有一句人话
  assert.equal(j.intervals[0].from, 1);
  assert.equal(j.intervals[0].excess, 3);
});

test('端到端 plan: 排得下时给出槽位表', () => {
  const r = cli('plan', '--tasks', ex('tasks.fits.jsonl'), '--capacity', ex('capacity.json'));
  assert.equal(r.status, 0);
  assert.match(r.stdout, /槽位/);
  assert.match(r.stdout, /用到的槽位\s+: 6\/6/);
});

test('端到端 plan: 排不下时明确说"不是可行解"', () => {
  const r = cli('plan', '--tasks', ex('tasks.overflow.jsonl'), '--capacity', ex('capacity.json'));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /尽力而为/);
});

test('端到端 admit: 按顺序收，被拒的给出原因', () => {
  const r = cli('admit', '--tasks', ex('tasks.overflow.jsonl'), '--capacity', ex('capacity.json'));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /接受\s+: 7 条/);
  assert.match(r.stdout, /第一条被拒\s+: 第 6 条/);
  assert.match(r.stdout, /no-capacity/);
});

test('端到端: 缺参数 → 2', () => {
  assert.equal(cli('check', '--tasks', ex('tasks.fits.jsonl')).status, 2);
  assert.equal(cli('check').status, 2);
});

test('端到端: 未知子命令 → 2', () => {
  assert.equal(cli('frobnicate').status, 2);
});

test('端到端: 空任务集 → 3（不是 0）', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qs-'));
  const f = path.join(dir, 'empty.jsonl');
  writeFileSync(f, '');
  const r = cli('check', '--tasks', f, '--capacity', ex('capacity.json'));
  assert.equal(r.status, 3);
  rmSync(dir, { recursive: true, force: true });
});

test('端到端: 坏的容量配置 → 2，不崩栈', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qs-'));
  const f = path.join(dir, 'bad.json');
  writeFileSync(f, '{"slots": 3, "cap": [1, 1]}');
  const r = cli('check', '--tasks', ex('tasks.fits.jsonl'), '--capacity', f);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /长度 2 与 slots 3 不一致/);
  rmSync(dir, { recursive: true, force: true });
});

test('端到端: --version 与 --help 都是 0', () => {
  assert.equal(cli('--version').status, 0);
  assert.equal(cli('--help').status, 0);
});

test('端到端: 无参数 → 打印用法并返回 2', () => {
  const r = cli();
  assert.equal(r.status, 2);
  assert.match(r.stdout, /用法/);
});
