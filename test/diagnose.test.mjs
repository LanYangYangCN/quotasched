import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeCapacity } from '../src/tasks.mjs';
import { checkFeasible } from '../src/schedule.mjs';
import { hallViolations, minimalConflictCore, suggestRemoval, diagnose } from '../src/diagnose.mjs';

const cap = (arr, budget) => normalizeCapacity({ slots: arr.length, cap: arr, budget });
const t = (id, ready, deadline, cost = 0) => ({ id, ready, deadline, cost });

// 热点：[1,2] 里挤了 6 条，区间容量只有 3
const HOTSPOT = [
  t('t1', 0, 1), t('t2', 0, 1),
  t('t3', 1, 2), t('t4', 1, 2), t('t5', 1, 2), t('t6', 1, 2), t('t7', 1, 2), t('t8', 1, 2),
  t('t9', 3, 5), t('t10', 3, 5),
];
const HOT_CAP = () => cap([2, 2, 1, 2, 2, 2]);

test('hallViolations: 找到超额区间，并报出区间内被挤住的任务', () => {
  const v = hallViolations(HOTSPOT, HOT_CAP(), { top: 3 });
  assert.ok(v.length > 0);
  const first = v[0];
  assert.equal(first.from, 1);
  assert.equal(first.to, 2);
  assert.equal(first.demand, 6);
  assert.equal(first.capacity, 3);
  assert.equal(first.excess, 3);
  assert.deepEqual(first.tasks, ['t3', 't4', 't5', 't6', 't7', 't8']);
});

test('hallViolations: 超额大的优先，同超额时区间更短的优先', () => {
  const v = hallViolations(HOTSPOT, HOT_CAP(), { top: 3 });
  // [1,2] 与 [0,2] 都是超额 3，但 [1,2] 更短 —— 更精确的证据排前面
  assert.equal(v[0].from, 1);
  assert.equal(v[0].to, 2);
  assert.equal(v[1].from, 0);
  assert.equal(v[1].to, 2);
});

test('hallViolations: 可行时返回空数组（不制造噪音）', () => {
  const tasks = [t('a', 0, 1), t('b', 1, 2)];
  assert.deepEqual(hallViolations(tasks, cap([1, 1])), []);
});

test('hallViolations: deadline 超出 horizon 要截到 T-1，否则整条被漏掉', () => {
  // cap 全 0，任何任务都排不下；deadline=99 若不被截断，就不会被任何区间算进去
  const v = hallViolations([t('a', 0, 99)], cap([0, 0]));
  assert.equal(v.length, 1);
  assert.equal(v[0].from, 0);
  assert.equal(v[0].to, 1);
  assert.equal(v[0].demand, 1);
});

// ── 冲突集（MUS）──────────────────────────────────────────────────────────

test('minimalConflictCore: 冲突集自己排不下，且删掉其中任何一条就散了', () => {
  const capacity = HOT_CAP();
  const { core, checks } = minimalConflictCore(HOTSPOT, capacity);
  assert.equal(core.length, 4);
  assert.ok(checks > 1);
  // 冲突集本身不可行
  assert.equal(checkFeasible(core, capacity).feasible, false);
  // 极小性：从冲突集里去掉任何一条，这一撮就可行了
  for (const c of core) {
    const smaller = core.filter((x) => x.id !== c.id);
    assert.equal(checkFeasible(smaller, capacity).feasible, true, `去掉 ${c.id} 后冲突集应该散了`);
  }
});

test('minimalConflictCore: 可行时为空，且只跑一次检查', () => {
  const { core, checks } = minimalConflictCore([t('a', 0, 1)], cap([1]));
  assert.deepEqual(core, []);
  assert.equal(checks, 1);
});

test('minimalConflictCore: 窗口越界的任务单独成为冲突集（跟容量无关）', () => {
  const { core } = minimalConflictCore([t('ok', 0, 0), t('far', 7, 9)], cap([1, 1]));
  assert.deepEqual(core.map((x) => x.id), ['far']);
});

// ── 建议删除集 ────────────────────────────────────────────────────────────

test('suggestRemoval: 删掉之后整批真的排得下', () => {
  const capacity = HOT_CAP();
  const { removed, rest, feasible } = suggestRemoval(HOTSPOT, capacity);
  assert.equal(feasible, true);
  assert.equal(checkFeasible(rest, capacity).feasible, true);
  assert.ok(removed.length > 0);
});

test('suggestRemoval: 热点案例只需删 3 条，比冲突集的 4 条更少', () => {
  const capacity = HOT_CAP();
  const { removed } = suggestRemoval(HOTSPOT, capacity);
  const { core } = minimalConflictCore(HOTSPOT, capacity);
  // 这是本项目最容易被搞混的一处：冲突集 4 条，实际只需删 3 条。
  // 把 MUS 当删除清单会多删一条，而且用户不会发现。
  assert.equal(removed.length, 3);
  assert.equal(core.length, 4);
  assert.ok(removed.every((r) => r.why.startsWith('interval 1..2')));
});

test('suggestRemoval: 预算超支时只需删 1 条（冲突集却是 3 条）', () => {
  const capacity = cap([5, 5], 10);
  const tasks = [t('a', 0, 1, 4), t('b', 0, 1, 4), t('c', 0, 1, 4)];
  const { removed, rest } = suggestRemoval(tasks, capacity);
  const { core } = minimalConflictCore(tasks, capacity);
  assert.equal(removed.length, 1);
  assert.equal(core.length, 3);
  assert.equal(checkFeasible(rest, capacity).feasible, true);
});

test('suggestRemoval: 越界任务先删，理由标 out-of-range', () => {
  const capacity = cap([1, 1]);
  const { removed, rest } = suggestRemoval([t('a', 0, 0), t('far', 9, 9)], capacity);
  assert.deepEqual(removed.map((r) => [r.id, r.why]), [['far', 'out-of-range']]);
  assert.equal(checkFeasible(rest, capacity).feasible, true);
});

test('suggestRemoval: 可行时不删任何东西', () => {
  const { removed, feasible } = suggestRemoval([t('a', 0, 0)], cap([1]));
  assert.deepEqual(removed, []);
  assert.equal(feasible, true);
});

// ── 诊断汇总 ──────────────────────────────────────────────────────────────

test('diagnose: 可行时不给证据、不给冲突集、不给删除建议', () => {
  const res = diagnose([t('a', 0, 1)], cap([1]));
  assert.equal(res.feasible, true);
  assert.deepEqual(res.intervals, []);
  assert.deepEqual(res.conflict.core, []);
  assert.deepEqual(res.removal.removed, []);
  assert.deepEqual(res.outOfRange, []);
  assert.equal(res.cost, 0);
  assert.equal(res.totalCap, 1);
});

test('diagnose: 排不下时同时给出区间证据、冲突集、删除建议', () => {
  const res = diagnose(HOTSPOT, HOT_CAP(), { top: 2 });
  assert.equal(res.feasible, false);
  assert.equal(res.slotOk, false);
  assert.equal(res.budgetOk, true);
  assert.ok(res.intervals.length > 0);
  assert.equal(res.conflict.core.length, 4);
  assert.equal(res.removal.removed.length, 3);
  // 冲突集自己的证据只取一条
  assert.equal(res.coreIntervals.length, 1);
  assert.equal(res.coreIntervals[0].demand, 4);
  assert.equal(res.coreIntervals[0].capacity, 3);
});

test('diagnose: 只是预算不够时，不报区间证据', () => {
  const res = diagnose([t('a', 0, 0, 100)], cap([1], 10));
  assert.equal(res.slotOk, true);
  assert.equal(res.budgetOk, false);
  assert.equal(res.feasible, false);
  assert.deepEqual(res.intervals, []);
  assert.deepEqual(res.removal.removed.map((r) => r.why), ['budget']);
});

test('diagnose: outOfRange 单独列出，与容量问题分开', () => {
  const res = diagnose([t('a', 0, 0), t('far', 9, 9)], cap([1, 1]));
  assert.equal(res.feasible, false);
  assert.deepEqual(res.outOfRange, ['far']);
  assert.deepEqual(res.conflict.core.map((x) => x.id), ['far']);
});

test('diagnose: 空任务集 → feasible=true，交给调用方判"证据不足"', () => {
  const res = diagnose([], cap([1]));
  assert.equal(res.n, 0);
  assert.equal(res.feasible, true);
  assert.deepEqual(res.conflict.core, []);
});
