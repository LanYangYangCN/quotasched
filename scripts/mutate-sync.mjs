#!/usr/bin/env node
/**
 * mutate-sync.mjs —— 对账脚本的变异测试。
 *
 * 为什么必须有这个文件：**把 check-docs-sync.mjs 改成永真，它照样报「6/6 项一致」**。
 * 一个从不失败的对账脚本比没有对账脚本更糟 —— 它给的是虚假绿灯。
 *
 * 做法：逐个注入一处「真实但错误」的改动 → 跑 sync → 断言它退出码 1
 * 且**预期的那一项**报了错 → 从内存备份恢复。
 *
 * 每个变异都先 `assert from in text` 再替换：
 * 目标串写错时 `String.replace` 不报错、返回原串，变异等于没注入，
 * 然后你会得到「变异没被抓」的假结论，去改本来对的脚本。
 *
 * 运行：npm run mutate
 * 退出码：0 全部被抓 · 1 有变异没被抓
 */

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const abs = (rel) => path.join(ROOT, rel);

// 用例数会随开发变化，锚点不能写死数字 —— 写死的话每次加用例都要改变异脚本，
// 而改漏了会在 assert 处直接崩，看起来像「变异没被抓」。
const DECLARED_CASES = /当前用例 \*\*(\d+)\*\* 个/.exec(readFileSync(abs('README.md'), 'utf8'));
assert.ok(DECLARED_CASES, 'README 里找不到「当前用例 **N** 个」');

const MUTATIONS = [
  {
    label: 'README 用例数 +1',
    expect: '用例数',
    edits: [
      {
        file: 'README.md',
        from: `当前用例 **${DECLARED_CASES[1]}** 个`,
        to: `当前用例 **${Number(DECLARED_CASES[1]) + 1}** 个`,
      },
    ],
  },
  {
    label: 'index.mjs 少导出一个',
    expect: '导出数',
    edits: [{ file: 'src/index.mjs', from: "export { renderCheck, renderPlan, renderAdmit } from './report.mjs';\n", to: '' }],
  },
  {
    // 必须两处一起改：只改 checkExitCode 的话，admitExitCode 里还有 `return 3`，
    // 退出码词汇表仍然是 {0,1,2,3}，对账脚本会（正确地）不报错。
    label: '把退出码 3 从代码里彻底去掉（两处）',
    expect: '退出码',
    edits: [
      {
        file: 'src/cli.mjs',
        from: 'export function checkExitCode({ n, feasible }) {\n  if (n === 0) return 3;',
        to: 'export function checkExitCode({ n, feasible }) {\n  if (n === 0) return 1;',
      },
      {
        file: 'src/cli.mjs',
        from: 'export function admitExitCode({ n, rejected }) {\n  if (n === 0) return 3;',
        to: 'export function admitExitCode({ n, rejected }) {\n  if (n === 0) return 1;',
      },
    ],
  },
  {
    label: 'cli.mjs 加一个假子命令',
    expect: '命令表',
    edits: [
      {
        file: 'src/cli.mjs',
        from: '    default:\n      return fail(`未知子命令',
        to: "    case 'frobnicate':\n      return;\n    default:\n      return fail(`未知子命令",
      },
    ],
  },
  {
    label: 'TASK_FIELDS 少一个字段',
    expect: '字段表',
    edits: [
      { file: 'src/tasks.mjs', from: "Object.freeze(['id', 'ready', 'deadline', 'cost'])", to: "Object.freeze(['id', 'ready', 'deadline'])" },
    ],
  },
  {
    label: 'package.json 加一个运行时依赖',
    expect: '零依赖',
    edits: [{ file: 'package.json', from: '"dependencies":{}', to: '"dependencies":{"left-pad":"1.0.0"}' }],
  },
];

const runSync = () => spawnSync(process.execPath, ['scripts/check-docs-sync.mjs'], { cwd: ROOT, encoding: 'utf8' });

// 先确认基线是绿的：否则「变异被抓」毫无意义
{
  const base = runSync();
  assert.equal(base.status, 0, `基线就不一致，先修好再谈变异测试:\n${base.stdout}`);
}

let caught = 0;
for (const m of MUTATIONS) {
  const backups = new Map();
  try {
    for (const e of m.edits) {
      const file = abs(e.file);
      if (!backups.has(file)) backups.set(file, readFileSync(file, 'utf8'));
      const current = readFileSync(file, 'utf8');
      assert.ok(current.includes(e.from), `变异「${m.label}」的锚点不存在于 ${e.file}: ${JSON.stringify(e.from)}`);
      writeFileSync(file, current.replace(e.from, e.to));
    }

    const r = runSync();
    const failedChecks = [...(r.stdout ?? '').matchAll(/✗\s+(\S+)/g)].map((x) => x[1]);
    if (r.status === 1 && failedChecks.includes(m.expect)) {
      caught += 1;
      process.stdout.write(`  ✓ ${m.label} → ${m.expect} 报错，退出码 1\n`);
    } else {
      process.stdout.write(
        `  ✗ ${m.label} → 退出码 ${r.status}（应为 1），报错项 [${failedChecks.join(', ')}]（应含 ${m.expect}）\n`,
      );
      process.exitCode = 1;
    }
  } finally {
    for (const [file, text] of backups) writeFileSync(file, text);
  }
}

// 恢复后再确认一次基线，防止 finally 没写干净
{
  const after = runSync();
  assert.equal(after.status, 0, `变异恢复后基线不绿，有文件没还原干净:\n${after.stdout}`);
}

process.stdout.write(`\n${caught}/${MUTATIONS.length} 个变异全部被抓\n`);
if (caught !== MUTATIONS.length) process.exitCode = 1;
