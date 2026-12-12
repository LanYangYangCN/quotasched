import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeCapacity } from '../src/tasks.mjs';
import { edfSchedule, checkFeasible } from '../src/schedule.mjs';
import { hallViolations } from '../src/diagnose.mjs';

const cap = (arr) => normalizeCapacity({ slots: arr.length, cap: arr });
const t = (id, ready, deadline, cost = 0) => ({ id, ready, deadline, cost });

// ── 基础行为 ──────────────────────────────────────────────────────────────

test('edfSchedule: 窗口宽松时按槽位顺序填满', () => {
  const tasks = [t('a', 0, 2), t('b', 0, 2), t('c', 0, 2)];
  const r = edfSchedule(tasks, cap([1, 1, 1]));
  assert.equal(r.feasible, true);
  assert.deepEqual(r.slots.map((s) => s.tasks), [['a'], ['b'], ['c']]);
  assert.equal(r.usedSlots, 3);
});

test('edfSchedule: 截止更早的先排（EDF 的核心）', () => {
  // b 的窗口更窄，必须先排 b，否则 b 会被挤出
  const tasks = [t('a', 0, 1), t('b', 0, 0)];
  const r = edfSchedule(tasks, cap([1, 1]));
  assert.equal(r.feasible, true);
  assert.deepEqual(r.slots[0].tasks, ['b']);
  assert.deepEqual(r.slots[1].tasks, ['a']);
});

test('edfSchedule: 同 deadline 按 id 字典序，保证可复现', () => {
  const r1 = edfSchedule([t('z', 0, 1), t('a', 0, 1)], cap([1, 1]));
  const r2 = edfSchedule([t('a', 0, 1), t('z', 0, 1)], cap([1, 1]));
  assert.deepEqual(r1.slots.map((s) => s.tasks), r2.slots.map((s) => s.tasks));
  assert.deepEqual(r1.slots[0].tasks, ['a']);
});

test('edfSchedule: 容量不足时 unplaced 的 reason 是 no-capacity', () => {
  const r = edfSchedule([t('a', 0, 0), t('b', 0, 0)], cap([1]));
  assert.equal(r.feasible, false);
  assert.deepEqual(r.unplaced, [{ id: 'b', reason: 'no-capacity' }]);
});

test('edfSchedule: 窗口越界的 reason 是 out-of-range，不是容量问题', () => {
  const r = edfSchedule([t('late', 5, 9)], cap([1, 1, 1]));
  assert.equal(r.feasible, false);
  assert.deepEqual(r.unplaced, [{ id: 'late', reason: 'out-of-range' }]);
});

test('edfSchedule: 两种排不上的原因必须分开报', () => {
  const r = edfSchedule([t('far', 9, 9), t('a', 0, 0), t('b', 0, 0)], cap([1]));
  assert.equal(r.feasible, false);
  const byId = new Map(r.unplaced.map((u) => [u.id, u.reason]));
  assert.equal(byId.get('far'), 'out-of-range');
  assert.equal(byId.get('b'), 'no-capacity');
});

test('edfSchedule: deadline 超出 horizon 等价于 horizon 末尾，不算越界', () => {
  const r = edfSchedule([t('a', 0, 99)], cap([1, 1]));
  assert.equal(r.feasible, true);
  assert.equal(r.unplaced.length, 0);
});

test('edfSchedule: 容量为 0 的槽位等于不存在', () => {
  const r = edfSchedule([t('a', 0, 2)], cap([0, 1, 0]));
  assert.equal(r.feasible, true);
  assert.deepEqual(r.slots[1].tasks, ['a']);
});

test('edfSchedule: 空任务集 → 可行（调用方负责把空集当"证据不足"）', () => {
  const r = edfSchedule([], cap([1, 1]));
  assert.equal(r.feasible, true);
  assert.equal(r.unplaced.length, 0);
});

test('checkFeasible: 预算超了也算不可行', () => {
  const c = normalizeCapacity({ slots: 2, cap: 1, budget: 10 });
  const r = checkFeasible([t('a', 0, 1, 8), t('b', 0, 1, 8)], c);
  assert.equal(r.slotOk, true);
  assert.equal(r.budgetOk, false);
  assert.equal(r.feasible, false);
  assert.equal(r.cost, 16);
});

test('checkFeasible: 预算恰好等于合计时可行（≤ 不是 <）', () => {
  const c = normalizeCapacity({ slots: 2, cap: 1, budget: 10 });
  assert.equal(checkFeasible([t('a', 0, 1, 10)], c).feasible, true);
});

// ── 对拍：EDF 必须与穷举完全一致 ──────────────────────────────────────────

/** 穷举所有"任务 → 槽位"的指派，判断是否存在合法解。小规模才跑。 */
function bruteForceFeasible(tasks, capacity) {
  const T = capacity.slots;
  const used = new Array(T).fill(0);
  const go = (i) => {
    if (i === tasks.length) return true;
    const task = tasks[i];
    const hi = Math.min(task.deadline, T - 1);
    for (let s = task.ready; s <= hi; s += 1) {
      if (used[s] >= capacity.cap[s]) continue;
      used[s] += 1;
      if (go(i + 1)) return true;
      used[s] -= 1;
    }
    return false;
  };
  return go(0);
}

test('对拍：EDF 与穷举在 400 个随机小实例上结论完全一致', () => {
  // 固定种子的 LCG：Math.random 会让失败不可复现，而不可复现的失败等于没测
  let seed = 20261212;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));

  let capacityInfeasible = 0;
  let outOfRangeInfeasible = 0;
  let hallMissed = 0;
  for (let iter = 0; iter < 400; iter += 1) {
    const T = ri(1, 4);
    const n = ri(0, 5);
    const capacity = cap(Array.from({ length: T }, () => ri(0, 2)));
    const tasks = Array.from({ length: n }, (_, i) => {
      const ready = ri(0, T + 1);
      return t(`t${i}`, ready, ready + ri(0, 2));
    });

    const edf = edfSchedule(tasks, capacity).feasible;
    const brute = bruteForceFeasible(tasks, capacity);
    assert.equal(edf, brute, `EDF=${edf} 穷举=${brute}；tasks=${JSON.stringify(tasks)} cap=${capacity.cap}`);

    if (edf) continue;

    // 窗口越界的实例，不可行的原因与容量无关，Hall 本来就不该报它。
    // 第一版没分开计，把 161 个越界实例算成「Hall 漏报」，
    // 差点去改一个本来正确的算法。
    if (tasks.some((x) => x.ready > T - 1)) {
      outOfRangeInfeasible += 1;
      continue;
    }
    capacityInfeasible += 1;
    // 反向验证「区间 Hall 条件是充要的」这条文档主张：
    // 纯容量导致的不可行却找不到任何超额区间，说明注释在撒谎，必须降级成"必要不充分"。
    if (hallViolations(tasks, capacity, { top: 1 }).length === 0) hallMissed += 1;
  }
  assert.equal(hallMissed, 0, `有 ${hallMissed} 个纯容量不可行实例没找到超额区间`);
  // 样本里两类失败都必须真的出现过，否则这个对拍只证明了"全都能排下"
  assert.ok(capacityInfeasible > 20, `纯容量不可行实例只有 ${capacityInfeasible} 个`);
  assert.ok(outOfRangeInfeasible > 5, `窗口越界实例只有 ${outOfRangeInfeasible} 个`);
});
