#!/usr/bin/env node
/**
 * cli.mjs —— 命令行入口。
 *
 * 退出码：0 可行 · 1 排不下 / 有拒绝 · 2 用法或输入错误 · 3 证据不可信
 * 不用 process.exit()：管道场景会丢未 flush 的 stdout。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { normalizeTasks, normalizeCapacity, TASK_FIELDS } from './tasks.mjs';
import { diagnose } from './diagnose.mjs';
import { admitAll } from './admit.mjs';
import { renderCheck, renderPlan, renderAdmit } from './report.mjs';

export const VERSION = '0.1.0';

const USAGE = `quotasched ${VERSION} —— 排不下的时候，卡在哪几条任务

用法：
  quotasched check  --tasks <t.jsonl> --capacity <c.json> [--top 3] [--json]
  quotasched plan   --tasks <t.jsonl> --capacity <c.json> [--json]
  quotasched admit  --tasks <t.jsonl> --capacity <c.json> [--json]
  quotasched --version | --help

退出码：0 可行 · 1 排不下 · 2 用法错误 · 3 证据不可信`;

const NUMERIC_FLAGS = new Set(['top']);

function fail(msg) {
  process.stderr.write(`quotasched: ${msg}\n`);
  process.stderr.write('试一下 quotasched --help\n');
  process.exitCode = 2;
}

function intArg(value, name) {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${name} 需要一个数字`);
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`${name} 需要整数，收到 "${value}"`);
  return n;
}

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--') {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      let val = eq >= 0 ? a.slice(eq + 1) : undefined;
      if (val === undefined) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          val = next;
          i += 1;
        } else {
          val = true;
        }
      }
      if (out[key] === undefined) out[key] = val;
      else if (Array.isArray(out[key])) out[key].push(val);
      else out[key] = [out[key], val];
      continue;
    }
    out._.push(a);
  }
  return out;
}

export function requireValues(args) {
  for (const k of NUMERIC_FLAGS) {
    const v = args[k];
    if (v === true) throw new Error(`--${k} 需要一个值`);
    if (Array.isArray(v)) throw new Error(`--${k} 只能给一次`);
  }
}

/** 读任务文件：JSONL 一行一条，或顶层 JSON 数组。 */
export function readTasks(file) {
  const text = readFileSync(file, 'utf8');
  const trimmed = text.trim();
  if (trimmed.length === 0) return { raw: [], malformed: 0 };
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed);
    if (!Array.isArray(arr)) throw new Error('JSON 顶层必须是数组');
    return { raw: arr, malformed: 0 };
  }
  const raw = [];
  let malformed = 0;
  for (const line of trimmed.split('\n')) {
    const l = line.trim();
    if (l.length === 0) continue;
    try {
      raw.push(JSON.parse(l));
    } catch {
      malformed += 1;
    }
  }
  return { raw, malformed };
}

/**
 * check / plan 的退出码。
 *
 * 空输入返回 3 而不是 0：0 条任务"全部排得下"是真空通过，
 * 把它当绿灯会让 CI 在数据源挂掉时依然报绿。
 */
export function checkExitCode({ n, feasible }) {
  if (n === 0) return 3;
  if (!feasible) return 1;
  return 0;
}

/** admit 的退出码。同样：没有候选不是"全部接受"。 */
export function admitExitCode({ n, rejected }) {
  if (n === 0) return 3;
  if (rejected > 0) return 1;
  return 0;
}

function loadInputs(args) {
  if (typeof args.tasks !== 'string') throw new Error('需要 --tasks <t.jsonl>');
  if (typeof args.capacity !== 'string') throw new Error('需要 --capacity <c.json>');
  const { raw, malformed } = readTasks(args.tasks);
  const capacity = normalizeCapacity(JSON.parse(readFileSync(args.capacity, 'utf8')));
  const tasks = normalizeTasks(raw);
  return { tasks, capacity, malformed };
}

// ── check ─────────────────────────────────────────────────────────────────
function cmdCheck(args) {
  let input;
  try {
    requireValues(args);
    input = loadInputs(args);
  } catch (err) {
    return fail(err.message);
  }
  const { tasks, capacity, malformed } = input;
  const top = args.top === undefined ? 3 : intArg(args.top, '--top');
  const res = diagnose(tasks, capacity, { top });
  res.name = path.basename(args.tasks, path.extname(args.tasks));
  const code = checkExitCode({ n: res.n, feasible: res.feasible });

  if (args.json) {
    process.stdout.write(
      JSON.stringify(
        {
          ok: code === 0,
          exitCode: code,
          n: res.n,
          malformed,
          feasible: res.feasible,
          slotOk: res.slotOk,
          budgetOk: res.budgetOk,
          cost: res.cost,
          budget: res.budget === Number.POSITIVE_INFINITY ? null : res.budget,
          outOfRange: res.outOfRange,
          intervals: res.intervals,
          conflictSet: res.conflict.core.map((t) => t.id),
          conflictChecks: res.conflict.checks,
          removal: res.removal.removed,
          unplaced: res.schedule.unplaced,
        },
        null,
        2,
      ) + '\n',
    );
  } else {
    if (malformed > 0) process.stdout.write(`（另有 ${malformed} 行无法解析，已跳过）\n`);
    process.stdout.write(renderCheck(res));
  }
  process.exitCode = code;
}

// ── plan ──────────────────────────────────────────────────────────────────
function cmdPlan(args) {
  let input;
  try {
    input = loadInputs(args);
  } catch (err) {
    return fail(err.message);
  }
  const { tasks, capacity, malformed } = input;
  const res = diagnose(tasks, capacity, { top: 1 });
  res.name = path.basename(args.tasks, path.extname(args.tasks));
  const code = checkExitCode({ n: res.n, feasible: res.feasible });

  if (args.json) {
    process.stdout.write(
      JSON.stringify(
        {
          ok: code === 0,
          exitCode: code,
          n: res.n,
          malformed,
          feasible: res.feasible,
          slots: res.schedule.slots,
          unplaced: res.schedule.unplaced,
          usedSlots: res.schedule.usedSlots,
        },
        null,
        2,
      ) + '\n',
    );
  } else {
    if (malformed > 0) process.stdout.write(`（另有 ${malformed} 行无法解析，已跳过）\n`);
    process.stdout.write(renderPlan(res));
  }
  process.exitCode = code;
}

// ── admit ─────────────────────────────────────────────────────────────────
function cmdAdmit(args) {
  let input;
  try {
    input = loadInputs(args);
  } catch (err) {
    return fail(err.message);
  }
  const { tasks, capacity, malformed } = input;
  const res = admitAll(tasks, capacity);
  res.name = path.basename(args.tasks, path.extname(args.tasks));
  const code = admitExitCode({ n: res.n, rejected: res.rejected.length });

  if (args.json) {
    process.stdout.write(
      JSON.stringify(
        {
          ok: code === 0,
          exitCode: code,
          n: res.n,
          malformed,
          accepted: res.accepted.map((t) => t.id),
          rejected: res.rejected,
          firstRejectIndex: res.firstRejectIndex,
          acceptRate: Number(res.acceptRate.toFixed(4)),
        },
        null,
        2,
      ) + '\n',
    );
  } else {
    if (malformed > 0) process.stdout.write(`（另有 ${malformed} 行无法解析，已跳过）\n`);
    process.stdout.write(renderAdmit(res));
  }
  process.exitCode = code;
}

// ── main ──────────────────────────────────────────────────────────────────
export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (args.help || args._.length === 0) {
    process.stdout.write(`${USAGE}\n`);
    if (args._.length === 0 && !args.help) process.exitCode = 2;
    return;
  }
  switch (args._[0]) {
    case 'check':
      return cmdCheck(args);
    case 'plan':
      return cmdPlan(args);
    case 'admit':
      return cmdAdmit(args);
    case 'version':
      process.stdout.write(`${VERSION}\n`);
      return;
    case 'help':
      process.stdout.write(`${USAGE}\n`);
      return;
    default:
      return fail(`未知子命令 ${args._[0]}`);
  }
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) main();
