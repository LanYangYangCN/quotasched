#!/usr/bin/env node
/**
 * check-docs-sync.mjs —— 文档与实现自动对账（6 项）。
 *
 * 设计纪律（前面几个项目踩出来的，逐条都真踩过）：
 *   1. **单一问题列表**：全部打印、全部影响退出码。分「硬失败/软问题」两个数组
 *      会让「README 写了代码里不存在的字段」查得出但看不见。
 *   2. **实跑优于静态计数**：用例数用 `node --test` 的 TAP 输出，不数 `test(`——
 *      静态数会漏嵌套。
 *   3. **退出码要抓整条表达式**：`process.exitCode = f(x)` 收不到字面量，
 *      而且 `const exit = f(); process.exitCode = exit;` 里函数名早就没了，
 *      必须再按**调用点**收集。
 *   4. **对账脚本必须做变异测试**（scripts/mutate-sync.mjs），
 *      否则改成永真它照样报"全部通过"。
 *   5. **报错要分三类**：代码错 / 文档错 / 检查口径错。第三类最容易误判成第一类，
 *      然后去改本来对的代码。
 *
 * 运行：npm run sync
 * 退出码：0 一致 · 1 不一致
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const checked = [];

const ok = (name, detail) => checked.push({ name, detail });
const bad = (name, detail) => problems.push({ name, detail });
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

function srcFiles(dir = path.join(ROOT, 'src')) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...srcFiles(p));
    else if (name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

/** 取 README 里 from..to 之间的片段；找不到返回空串（调用方按「文档缺失」报）。 */
function section(from, to) {
  const readme = read('README.md');
  const s = readme.indexOf(from);
  const e = s >= 0 ? readme.indexOf(to, s + from.length) : -1;
  return s >= 0 && e > s ? readme.slice(s, e) : '';
}

/**
 * 表格首列里被反引号包住的标识符。
 *
 * `mapFn` 不是可有可无的便利参数：退出码在文档里是字符串 `'1'`、在代码里是数字 `1`，
 * 不转换的话 `Set.has` 永远为假，两个内容完全相同的集合会被报成「完全不一致」。
 */
function tableKeys(block, re, mapFn = (x) => x) {
  return new Set(
    block
      .split('\n')
      .map((l) => re.exec(l))
      .filter(Boolean)
      .map((m) => mapFn(m[1])),
  );
}

function compare(name, codeSet, docSet, hint) {
  if (docSet.size === 0) return bad(name, `README 里找不到${hint}（文档缺失）`);
  const missing = [...codeSet].filter((v) => !docSet.has(v));
  const extra = [...docSet].filter((v) => !codeSet.has(v));
  if (missing.length || extra.length) {
    return bad(name, `代码有文档没写: [${missing.join(', ')}]；文档有代码没有: [${extra.join(', ')}]`);
  }
  return ok(name, `${docSet.size} 个一致`);
}

// ── 1. 用例数：实跑 node --test，解析 TAP ─────────────────────────────────
{
  const r = spawnSync(process.execPath, ['--test'], { cwd: ROOT, encoding: 'utf8' });
  const m = /^# tests (\d+)$/m.exec(r.stdout ?? '');
  const actual = m ? Number(m[1]) : NaN;
  const declared = /当前用例\s+\*\*(\d+)\*\*\s+个/.exec(read('README.md'));
  if (!Number.isFinite(actual)) bad('用例数', '实跑 node --test 没解析出 "# tests N"');
  else if (!declared) bad('用例数', 'README 里找不到「当前用例 **N** 个」（文档缺失）');
  else if (Number(declared[1]) !== actual) bad('用例数', `README 写 ${declared[1]}，实跑 ${actual}`);
  else ok('用例数', `${actual} 个（实跑）`);
}

// ── 2. 公开导出数：实跑 import ───────────────────────────────────────────
{
  const mod = await import(pathToFileURL(path.join(ROOT, 'src', 'index.mjs')).href);
  const actual = Object.keys(mod).length;
  const declared = /当前公开导出\s+\*\*(\d+)\*\*\s+个/.exec(read('README.md'));
  if (!declared) bad('导出数', 'README 里找不到「当前公开导出 **N** 个」（文档缺失）');
  else if (Number(declared[1]) !== actual) bad('导出数', `README 写 ${declared[1]}，实跑 import 得 ${actual}`);
  else ok('导出数', `${actual} 个（实跑 import）`);
}

// ── 3. 退出码集合：README §5.5 ↔ 源码 ────────────────────────────────────
{
  function braceBlock(text, openIdx) {
    let depth = 0;
    for (let i = openIdx; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') {
        depth -= 1;
        if (depth === 0) return text.slice(openIdx, i + 1);
      }
    }
    return '';
  }

  const texts = srcFiles().map((f) => readFileSync(f, 'utf8'));

  const fnReturns = new Map();
  for (const text of texts) {
    for (const m of text.matchAll(/function\s+([A-Za-z_$][\w$]*ExitCode)\s*\([^)]*\)\s*\{/g)) {
      const body = braceBlock(text, m.index + m[0].length - 1);
      const set = new Set();
      for (const r of body.matchAll(/return\s+([0-3])\s*;/g)) set.add(Number(r[1]));
      fnReturns.set(m[1], set);
    }
  }

  const codes = new Set();
  for (const text of texts) {
    // `[^;]+` 而不是 `[^;\n]+`：赋值表达式可能跨行
    for (const m of text.matchAll(/process\.exitCode\s*=\s*([^;]+);/g)) {
      const expr = m[1];
      for (const n of expr.matchAll(/\b([0-3])\b/g)) codes.add(Number(n[1]));
      for (const ref of expr.matchAll(/\b([A-Za-z_$][\w$]*ExitCode)\b/g)) {
        for (const c of fnReturns.get(ref[1]) ?? []) codes.add(c);
      }
    }
    // 按调用点补收：`const exit = f(); process.exitCode = exit;` 里函数名已经没了
    for (const call of text.matchAll(/\b([A-Za-z_$][\w$]*ExitCode)\s*\(/g)) {
      for (const c of fnReturns.get(call[1]) ?? []) codes.add(c);
    }
  }

  const docSet = tableKeys(section('### 5.5 退出码', '## 6.'), /^\|\s*`([0-3])`/, Number);
  compare('退出码', codes, docSet, '退出码表');
  // 退出码表是数字，提示信息里额外标一下实际集合，便于定位
  if (problems.some((p) => p.name === '退出码')) {
    problems[problems.length - 1].detail += `（代码实际用到 ${[...codes].sort().join('/')}）`;
  }
}

// ── 4. 命令表：README §4 ↔ cli.mjs 的 switch case ────────────────────────
{
  const cli = read('src/cli.mjs');
  const codeCmds = new Set();
  // 必须以字母开头：`--version` / `--help` / `-h` 是全局开关，不是子命令
  for (const m of cli.matchAll(/case '([a-z][a-z-]*)':/g)) codeCmds.add(m[1]);
  // version/help 是别名而不是子命令，两侧都去掉
  for (const skip of ['version', 'help']) codeCmds.delete(skip);

  const docSet = tableKeys(section('## 4. 命令', '## 5.'), /^\|\s*`([a-z][a-z-]*)/);
  for (const skip of ['version', 'help']) docSet.delete(skip);
  compare('命令表', codeCmds, docSet, '命令表');
}

// ── 5. 任务字段表：README §6.1 ↔ TASK_FIELDS ─────────────────────────────
{
  const { TASK_FIELDS } = await import(pathToFileURL(path.join(ROOT, 'src', 'tasks.mjs')).href);
  const codeSet = new Set(TASK_FIELDS);
  const docSet = tableKeys(section('### 6.1 任务', '### 6.2'), /^\|\s*`([a-z]+)`/);
  compare('字段表', codeSet, docSet, '任务字段表');
}

// ── 6. 零运行时依赖：两个依赖段都必须为空 ────────────────────────────────
{
  const pkg = JSON.parse(read('package.json'));
  const deps = Object.keys(pkg.dependencies ?? {});
  const dev = Object.keys(pkg.devDependencies ?? {});
  if (deps.length || dev.length) {
    bad('零依赖', `dependencies=[${deps.join(', ')}] devDependencies=[${dev.join(', ')}]`);
  } else ok('零依赖', '运行时与开发依赖均为 0');
}

// ── 输出 ─────────────────────────────────────────────────────────────────
for (const c of checked) console.log(`  ✓ ${c.name.padEnd(8)} ${c.detail}`);
if (problems.length > 0) {
  console.log('');
  for (const p of problems) console.log(`  ✗ ${p.name.padEnd(8)} ${p.detail}`);
  console.log(`\n${checked.length}/${checked.length + problems.length} 项一致，${problems.length} 项不一致`);
  process.exitCode = 1;
} else {
  console.log(`\n${checked.length}/${checked.length} 项一致`);
}
