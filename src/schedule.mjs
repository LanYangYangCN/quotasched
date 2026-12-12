/**
 * schedule.mjs —— 依赖 tasks（单向，无环）。
 *
 * 唯一排布算法：**EDF（最早截止优先）**。
 *
 * 为什么只用一个贪心就够：本模型里每个任务都是**单位作业**（占一个槽位、时长一个槽），
 * 槽位 s 的容量是 cap[s]。这等价于「任务 ↔ 槽位」的区间二部图匹配 ——
 * 每个任务的可用槽位是连续区间 [ready, deadline]。
 * 对这种结构，EDF 是**最优**的：按槽位推进，每槽取可用任务里 deadline 最早的那些，
 * 只要存在可行排布，EDF 一定能排出来。
 *
 * 这条结论不是"我觉得"，`test/schedule.test.mjs` 里有对拍：
 * 随机小实例上 EDF 的结论必须与**穷举所有匹配**的结论完全一致。
 * 一旦对拍失败，说明这条注释是错的，而不是测试写错了。
 */

import { capAt } from './tasks.mjs';

/** 堆比较：deadline 升序，同 deadline 按 id 升序（保证同一输入永远得到同一输出）。 */
function before(a, b) {
  if (a.deadline !== b.deadline) return a.deadline < b.deadline;
  return a.id < b.id;
}

function heapPush(h, x) {
  h.push(x);
  let i = h.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (!before(h[i], h[p])) break;
    const tmp = h[p];
    h[p] = h[i];
    h[i] = tmp;
    i = p;
  }
}

function heapPop(h) {
  const top = h[0];
  const last = h.pop();
  if (h.length > 0) {
    h[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < h.length && before(h[l], h[m])) m = l;
      if (r < h.length && before(h[r], h[m])) m = r;
      if (m === i) break;
      const tmp = h[m];
      h[m] = h[i];
      h[i] = tmp;
      i = m;
    }
  }
  return top;
}

/**
 * EDF 排布。
 *
 * @returns {{
 *   feasible: boolean,
 *   slots: {slot:number, cap:number, tasks:string[], slack:number}[],
 *   unplaced: {id:string, reason:string}[],
 *   usedSlots: number,
 * }}
 *
 * `unplaced` 的 reason 分两种，必须分开：
 *   - `out-of-range`：窗口与 [0, slots-1] 没有交集 —— 这是配置错误，不是容量不足
 *   - `no-capacity` ：窗口内有槽位，但都被更高优先级的任务占满了
 * 把两者混成一个"排不下"，会让人去加容量，而真正该改的是窗口。
 */
export function edfSchedule(tasks, capacity) {
  const T = capacity.slots;
  const ordered = [...tasks].sort((a, b) => {
    if (a.ready !== b.ready) return a.ready - b.ready;
    // 必须能返回 0：id 重复时 before 两个方向都是 false，
    // 硬返回 -1/1 会让比较器不自洽，排序结果随引擎实现漂移。
    return before(a, b) ? -1 : before(b, a) ? 1 : 0;
  });
  const heap = [];
  const slots = [];
  const unplaced = [];
  let p = 0;

  // 窗口整体落在 horizon 外的任务：先挑出来，它们跟容量一点关系都没有
  const inRange = [];
  for (const t of ordered) {
    if (t.deadline < 0 || t.ready > T - 1) unplaced.push({ id: t.id, reason: 'out-of-range' });
    else inRange.push(t);
  }

  for (let s = 0; s < T; s += 1) {
    while (p < inRange.length && inRange[p].ready <= s) {
      heapPush(heap, inRange[p]);
      p += 1;
    }
    const cap = capAt(capacity, s);
    const picked = [];
    while (picked.length < cap && heap.length > 0) {
      const t = heapPop(heap);
      if (t.deadline < s) {
        // 截止时间已过还没排上 —— EDF 下这一定是真排不下，不是排布顺序问题
        unplaced.push({ id: t.id, reason: 'no-capacity' });
        continue;
      }
      picked.push(t.id);
    }
    slots.push({ slot: s, cap, tasks: picked, slack: cap - picked.length });
  }

  // 堆里剩下的：窗口在 horizon 内，但直到最后一个槽位都没轮到
  while (heap.length > 0) unplaced.push({ id: heapPop(heap).id, reason: 'no-capacity' });
  // ready 超过最后一个槽位的
  for (; p < inRange.length; p += 1) unplaced.push({ id: inRange[p].id, reason: 'out-of-range' });

  return {
    feasible: unplaced.length === 0,
    slots,
    unplaced,
    usedSlots: slots.filter((x) => x.tasks.length > 0).length,
  };
}

/**
 * 完整可行性 = 槽位排得下 **且** 总代价不超预算。
 *
 * 两个约束刻意保持**可分离**：槽位约束用 EDF 精确判定，预算约束是一次求和。
 * 如果把 cost 也做成逐槽容量（同时限 QPS 与限 token/秒），问题就变成二维装箱，
 * 再也不能给精确结论 —— 那时工具只能给近似，而近似答案在"为什么排不下"这个问题上
 * 毫无价值。宁可只回答一个能证明的问题。
 */
export function checkFeasible(tasks, capacity) {
  const sched = edfSchedule(tasks, capacity);
  let cost = 0;
  for (const t of tasks) cost += t.cost;
  const budgetOk = cost <= capacity.budget;
  return {
    feasible: sched.feasible && budgetOk,
    slotOk: sched.feasible,
    budgetOk,
    cost,
    budget: capacity.budget,
    schedule: sched,
  };
}
