/**
 * demo.mjs —— 五组断言，全部断言「结论正确」而不是「能跑通」。
 *
 * 每个断言都落到具体 id / 具体数字 / 具体枚举上。
 * 写 `assert.ok(res.removal)` 这种"非空即过"的断言，代码全错也照样绿。
 */

import assert from 'node:assert/strict';

import { normalizeCapacity } from '../src/tasks.mjs';
import { edfSchedule, checkFeasible } from '../src/schedule.mjs';
import { hallViolations, minimalConflictCore, suggestRemoval, diagnose } from '../src/diagnose.mjs';
import { admitAll } from '../src/admit.mjs';

const line = (s) => process.stdout.write(`${s}\n`);
const cap = (arr, budget) => normalizeCapacity({ slots: arr.length, cap: arr, budget });
const t = (id, ready, deadline, cost = 0) => ({ id, ready, deadline, cost });

const HOTSPOT = [
  t('t1', 0, 1), t('t2', 0, 1),
  t('t3', 1, 2), t('t4', 1, 2), t('t5', 1, 2), t('t6', 1, 2), t('t7', 1, 2), t('t8', 1, 2),
  t('t9', 3, 5), t('t10', 3, 5),
];
const HOT_CAP = () => cap([2, 2, 1, 2, 2, 2]);

// ── 1. 冲突集 ≠ 删除集 ────────────────────────────────────────────────────
line('1) 冲突集（为什么排不下）≠ 删除集（该删哪几条）');

const { core } = minimalConflictCore(HOTSPOT, HOT_CAP());
const { removed, rest, feasible } = suggestRemoval(HOTSPOT, HOT_CAP());

assert.equal(core.length, 4);
assert.equal(removed.length, 3);
assert.equal(feasible, true);
// 冲突集自己不可行，且删掉其中任何一条就散了
assert.equal(checkFeasible(core, HOT_CAP()).feasible, false);
for (const c of core) {
  assert.equal(checkFeasible(core.filter((x) => x.id !== c.id), HOT_CAP()).feasible, true);
}
// 删除集删完必须真的排得下
assert.equal(checkFeasible(rest, HOT_CAP()).feasible, true);

line(`   冲突集 ${core.length} 条（${core.map((x) => x.id).join(', ')}），但只需删 ${removed.length} 条`);
line(`   删完剩下 ${rest.length} 条，checkFeasible = ${checkFeasible(rest, HOT_CAP()).feasible}`);
line('   把冲突集当删除清单会多删一条，而且用户不会发现。');
line('');

// ── 2. 区间证据是证明，不是估计 ────────────────────────────────────────────
line('2) 区间证据');

const [iv] = hallViolations(HOTSPOT, HOT_CAP(), { top: 1 });
assert.equal(iv.from, 1);
assert.equal(iv.to, 2);
assert.equal(iv.demand, 6);
assert.equal(iv.capacity, 3);
assert.equal(iv.excess, 3);
// 证据里列出的任务，窗口必须真的完全落在区间内
for (const id of iv.tasks) {
  const task = HOTSPOT.find((x) => x.id === id);
  assert.ok(task.ready >= iv.from && task.deadline <= iv.to, `${id} 的窗口没有完全落在区间内`);
}
assert.equal(iv.tasks.length, iv.demand);

line(`   槽位 ${iv.from}..${iv.to}：${iv.demand} 条只能落在这里，容量 ${iv.capacity}，超额 ${iv.excess}`);
line('   这不是"看起来挤"，是鸽笼：那些任务无处可去。');
line('');

// ── 3. 窗口越界与容量不足必须分开 ─────────────────────────────────────────
line('3) 两种"排不下"');

const mixed = edfSchedule([t('far', 9, 9), t('a', 0, 0), t('b', 0, 0)], cap([1]));
const reasons = new Map(mixed.unplaced.map((u) => [u.id, u.reason]));
assert.equal(reasons.get('far'), 'out-of-range');
assert.equal(reasons.get('b'), 'no-capacity');
assert.equal(mixed.feasible, false);

line(`   far → ${reasons.get('far')}（改窗口才有用）`);
line(`   b   → ${reasons.get('b')}（加容量或挪窗口）`);
line('   合成一个"排不下"会让人去加容量，而真正该改的是窗口。');
line('');

// ── 4. 预算与槽位可分离 ───────────────────────────────────────────────────
line('4) 预算与槽位是两个独立结论');

const budgetCase = checkFeasible([t('a', 0, 0, 100)], cap([1], 10));
assert.equal(budgetCase.slotOk, true);
assert.equal(budgetCase.budgetOk, false);
assert.equal(budgetCase.feasible, false);
assert.equal(budgetCase.cost, 100);
assert.equal(budgetCase.budget, 10);

const okCase = checkFeasible([t('a', 0, 0, 10)], cap([1], 10));
assert.equal(okCase.budgetOk, true, '预算恰好等于合计时必须算可行（≤ 不是 <）');

line(`   槽位排得下=${budgetCase.slotOk} 预算够=${budgetCase.budgetOk} → 整体可行=${budgetCase.feasible}`);
line('   分开报才知道该加槽位还是该加预算。');
line('');

// ── 5. 准入是贪心，顺序会改变结果 ─────────────────────────────────────────
line('5) 准入：顺序会改变收下哪一批');

const forward = admitAll(HOTSPOT, HOT_CAP());
const backward = admitAll([...HOTSPOT].reverse(), HOT_CAP());
assert.equal(forward.n, 10);
assert.equal(forward.accepted.length, 7);
assert.equal(forward.rejected.length, 3);
assert.equal(forward.firstRejectIndex, 5);
// 换个顺序，接受的数量可以不同 —— 这就是"贪心不是最优子集"的实证
assert.notDeepEqual(
  forward.accepted.map((x) => x.id),
  backward.accepted.map((x) => x.id),
);
assert.ok(forward.rejected.every((r) => r.kinds.includes('no-capacity')));
// 被拒的每一条都必须有具体原因，不能只说"拒了"
assert.ok(forward.rejected.every((r) => r.message.length > 0));

line(`   正序接受 ${forward.accepted.length}/10，倒序接受 ${backward.accepted.length}/10`);
line(`   正序被拒：${forward.rejected.map((r) => r.id).join(', ')}`);
line('   数量相同是巧合，集合不同才是重点：贪心结果依赖顺序。');
line('');

line('全部断言通过。');
