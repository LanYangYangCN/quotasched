/**
 * diagnose.mjs —— 依赖 tasks + schedule（单向，无环）。
 *
 * 本项目的核心问题不是「怎么排」，而是 **「排不下的时候，到底卡在哪几条」**。
 *
 * 两条互相独立的证据链：
 *   1. **区间证据**（Hall 条件）：某个区间 [from, to] 里，窗口完全落在区间内的任务数
 *      超过该区间的总容量。这是**证明**，不是猜测 —— 那些任务无处可去。
 *   2. **最小阻塞集**：删掉这几条（且只删这几条）就排得下。
 *      用逐条试删得到，是**极小**集不是最小集（后者是 NP 难）。
 *
 * 为什么区间证据能当证明：每个任务的可用槽位是一个连续区间，
 * 「任务 ↔ 槽位」构成区间二部图。这种结构下 Hall 条件限制在区间上就是
 * 充要条件（最大流最小割的紧割必然对应一个区间）。
 * 所以「存在超额区间」与「排不下」是等价的 —— 这条等价关系有随机对拍测试兜底。
 */

import { capAt } from './tasks.mjs';
import { checkFeasible } from './schedule.mjs';

/**
 * 找超额区间。
 *
 * 对每个左端点 `from`，扫右端点 `to`，统计「窗口完全落在 [from, to] 内」的任务数，
 * 与该区间总容量比较。取超额最大的那个区间作为该左端点的证据。
 *
 * 只取每个左端点的**最大超额**而不是列出全部超额区间：T² 个区间里绝大多数是
 * 同一个问题的放大版，全列出来只会淹没真正有用的那一条。
 */
export function hallViolations(tasks, capacity, opts = {}) {
  const T = capacity.slots;
  const top = Number.isInteger(opts.top) && opts.top > 0 ? opts.top : 3;

  // 窗口超出 horizon 的任务不参与区间统计（它们有自己的 out-of-range 结论）。
  // deadline 要**截到 T-1**：不截的话，deadline=100 的任务永远不会被任何区间算进去，
  // 于是 Hall 条件会漏掉它 —— 而它其实和 deadline=T-1 完全等价。
  const usable = tasks.filter((t) => t.ready <= T - 1 && Math.min(t.deadline, T - 1) >= t.ready);

  const found = [];
  for (let from = 0; from < T; from += 1) {
    const byDeadline = new Array(T).fill(0);
    for (const t of usable) {
      if (t.ready < from) continue;
      byDeadline[Math.min(t.deadline, T - 1)] += 1;
    }
    let demand = 0;
    let capSum = 0;
    let best = null;
    for (let to = from; to < T; to += 1) {
      demand += byDeadline[to];
      capSum += capAt(capacity, to);
      const excess = demand - capSum;
      if (excess > 0 && (best === null || excess > best.excess)) {
        best = { from, to, demand, capacity: capSum, excess };
      }
    }
    if (best) found.push(best);
  }

  // 超额大的优先；同超额时更短的区间优先（更精确的证据）
  found.sort((a, b) => b.excess - a.excess || a.to - a.from - (b.to - b.from) || a.from - b.from);

  return found.slice(0, top).map((v) => ({
    ...v,
    tasks: usable
      .filter((t) => t.ready >= v.from && Math.min(t.deadline, T - 1) <= v.to)
      .map((t) => t.id)
      .sort(),
  }));
}

/**
 * 最小冲突集（MUS）：**这一撮任务自己就排不下**，删掉其中任何一条它就散了。
 *
 * 它回答的是「为什么排不下」，**不是**「该删哪几条」。
 * 两者不是一回事，必须分开报：
 *   - 热点区间里 6 条挤 3 个位 → 冲突集是 4 条（4 > 3），但只需删 3 条就够；
 *   - 预算 10、三条各 4 → 冲突集是 3 条（12 > 10），但删 1 条就够。
 * 把 MUS 当成删除建议，会让用户多删任务 —— 而且删完还觉得自己做对了。
 *
 * 逐条试删：能删就永久删。顺序按 id 排序，保证同一输入永远得到同一答案
 * （否则报告不可复现，用户改一条任务后发现"冲突集"整组变了，会以为工具在乱说）。
 *
 * 复杂度：n+1 次可行性检查，每次 O((n+T) log n)。极小集提取的固有代价
 * （最小集是 NP 难，不做）。
 */
export function minimalConflictCore(tasks, capacity) {
  let checks = 1;
  if (checkFeasible(tasks, capacity).feasible) return { core: [], checks };

  let core = [...tasks].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const t of [...core]) {
    const cand = core.filter((x) => x.id !== t.id);
    checks += 1;
    if (!checkFeasible(cand, capacity).feasible) core = cand;
  }
  return { core, checks };
}

const width = (t) => t.deadline - t.ready;

/**
 * 建议删除集：删掉这些之后**整批真的排得下**。
 *
 * 贪心，每轮做一件有据可依的事：
 *   1. 窗口越界的任务先删（它们永远排不上，跟容量无关）
 *   2. 预算超了就删代价最大的那条
 *   3. 否则找超额最严重的区间，从**落在该区间内**的任务里删掉 `excess` 条，
 *      优先删窗口最窄的（最不灵活的那批），同宽度时删代价大的
 *
 * 不保证最少：最小删除集是覆盖问题的变体，NP 难。所以输出里明确写"贪心"。
 * 但每一条删除都对应一个具体的超额区间 —— 用户能自己判断删得对不对。
 */
export function suggestRemoval(tasks, capacity, opts = {}) {
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : tasks.length + 5;
  let current = [...tasks];
  const removed = [];
  let guard = limit;

  while (guard > 0) {
    guard -= 1;
    const f = checkFeasible(current, capacity);
    if (f.feasible) break;

    const far = current.filter((t) => t.ready > capacity.slots - 1);
    if (far.length > 0) {
      for (const t of far) removed.push({ id: t.id, why: 'out-of-range', task: t });
      current = current.filter((t) => t.ready <= capacity.slots - 1);
      continue;
    }

    if (!f.budgetOk) {
      const worst = [...current].sort((a, b) => b.cost - a.cost || (a.id < b.id ? -1 : 1))[0];
      removed.push({ id: worst.id, why: 'budget', task: worst });
      current = current.filter((t) => t.id !== worst.id);
      continue;
    }

    const [iv] = hallViolations(current, capacity, { top: 1 });
    if (!iv) break; // 区间 Hall 是充要的，走到这里说明有 bug —— 下一行会把它暴露出来
    const inside = current
      .filter((t) => iv.tasks.includes(t.id))
      .sort((a, b) => width(a) - width(b) || b.cost - a.cost || (a.id < b.id ? -1 : 1));
    const drop = inside.slice(0, iv.excess);
    if (drop.length === 0) break;
    for (const t of drop) removed.push({ id: t.id, why: `interval ${iv.from}..${iv.to}`, task: t });
    const dropIds = new Set(drop.map((t) => t.id));
    current = current.filter((t) => !dropIds.has(t.id));
  }

  return { removed, rest: current, feasible: checkFeasible(current, capacity).feasible };
}

/**
 * 完整诊断。
 *
 * @param {object[]} tasks 已归一的任务
 * @param {object} capacity 已归一的容量
 * @param {{top?:number}} opts
 */
export function diagnose(tasks, capacity, opts = {}) {
  const top = Number.isInteger(opts.top) && opts.top > 0 ? opts.top : 3;
  const f = checkFeasible(tasks, capacity);

  const outOfRange = f.schedule.unplaced
    .filter((u) => u.reason === 'out-of-range')
    .map((u) => u.id)
    .sort();

  const conflict = f.feasible ? { core: [], checks: 1 } : minimalConflictCore(tasks, capacity);
  const removal = f.feasible ? { removed: [], rest: [...tasks], feasible: true } : suggestRemoval(tasks, capacity);

  // 证据只在"排不下"时给。可行时列一堆没超额的区间是噪音。
  const intervals = f.slotOk ? [] : hallViolations(tasks, capacity, { top });
  // 冲突集自己的证据：解释"为什么这一撮互相冲突"
  const coreIntervals = conflict.core.length > 0 ? hallViolations(conflict.core, capacity, { top: 1 }) : [];

  return {
    n: tasks.length,
    feasible: f.feasible,
    slotOk: f.slotOk,
    budgetOk: f.budgetOk,
    cost: f.cost,
    budget: f.budget,
    totalCap: capacity.capTotal,
    slots: capacity.slots,
    outOfRange,
    intervals,
    coreIntervals,
    conflict,
    removal,
    schedule: f.schedule,
  };
}
