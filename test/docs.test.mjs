import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * README 里的示例输出必须是**真跑复制**的，不能手写。
 *
 * 这一条能反过来救实现：照 README 复现的输出对不上，往往就是实现有 bug，
 * 而不是文档写错了（前面几个项目里，这条救过三次）。
 */

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const README = readFileSync(path.join(ROOT, 'README.md'), 'utf8');

const run = (...args) => {
  const r = spawnSync(process.execPath, ['src/cli.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
  return { out: r.stdout, code: r.status };
};

/** 取 README 中 marker 之后第一个 ```text 代码块的内容。 */
function blockAfter(marker) {
  const i = README.indexOf(marker);
  assert.ok(i >= 0, `README 里找不到标记：${marker}`);
  const start = README.indexOf('```text\n', i);
  assert.ok(start >= 0, `标记 ${marker} 之后没有 text 代码块`);
  const end = README.indexOf('```', start + 8);
  assert.ok(end > start, `标记 ${marker} 之后的代码块没有闭合`);
  return README.slice(start + 8, end);
}

const EX = (n) => path.join('examples', n);

test('README §5.1 排得下的输出逐行一致', () => {
  const { out, code } = run('check', '--tasks', EX('tasks.fits.jsonl'), '--capacity', EX('capacity.json'));
  assert.equal(code, 0);
  assert.equal(blockAfter('### 5.1 排得下'), out);
});

test('README §5.2 排不下的输出逐行一致', () => {
  const { out, code } = run('check', '--tasks', EX('tasks.overflow.jsonl'), '--capacity', EX('capacity.json'));
  assert.equal(code, 1);
  assert.equal(blockAfter('### 5.2 排不下'), out);
});

test('README §5.3 排布输出逐行一致', () => {
  const { out, code } = run('plan', '--tasks', EX('tasks.fits.jsonl'), '--capacity', EX('capacity.json'));
  assert.equal(code, 0);
  assert.equal(blockAfter('### 5.3 排布'), out);
});

test('README §5.3 里"尽力而为"那段确实是 plan 的输出', () => {
  const { out } = run('plan', '--tasks', EX('tasks.overflow.jsonl'), '--capacity', EX('capacity.json'));
  const quoted = blockAfter('排不下时，`plan` 明确声明');
  // 这是部分引用，断言它逐行出现在真实输出里（而不是逐字相等）
  assert.ok(out.includes(quoted), `真实输出里没有这段引用：\n${quoted}`);
});

test('README §5.4 准入输出逐行一致', () => {
  const { out, code } = run('admit', '--tasks', EX('tasks.overflow.jsonl'), '--capacity', EX('capacity.json'));
  assert.equal(code, 1);
  assert.equal(blockAfter('### 5.4 准入'), out);
});

test('README 里所有 ```text 代码块都是真跑输出，没有手写的', () => {
  // 上面 5 条测试各认领一个块。数量对不上，说明有人加了第 6 段没跑过的输出。
  const blocks = [...README.matchAll(/```text\n/g)].length;
  assert.equal(blocks, 5, `README 里有 ${blocks} 个 text 代码块，预期 5 个（都被上面的测试认领）`);
});
