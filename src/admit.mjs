/**
 * admit.mjs —— 依赖 tasks + schedule + diagnose（单向，无环）。
 *
 * 在线准入：按**输入顺序**逐条判断"收下这条之后还排得下吗"。
 *
 * 这是一个贪心，不是最优子集 —— 结果依赖输入顺序，换一个顺序会收下另一批任务。
 * 这一点必须写在文档和输出里：把它当成"最优准入"会导致容量利用率被系统性低估，
 * 而用户完全不知道为什么"明明还有余量却拒了"。
 *
 * 不做最优子集的理由：最大可行子集是 NP 难（等价于带窗口的装箱），
 * 而一个"看起来最优其实不是"的答案，比一个"明确是贪心"的答案更危险。
 */

import { checkFeasible } from './schedule.mjs';
import { hallViolations } from './diagnose.mjs';

/** 单条任务的窗口是否与 horizon 有交集。 */
function windowOutside(task, capacity) {
  const last = capacity.slots - 1;
  return task.ready > last || Math.min(task.deadline, last) < task.ready;
}

/**
 * 逐条准入。
 *
 * @returns {{
 *   n:number, accepted:object[], rejected:{id:string,kinds:string[],message:string}[],
 *   firstRejectIndex:number, acceptRate:number,
 * }}
 */
export function admitAll(tasks, capacity) {
  const accepted = [];
  const rejected = [];
  let firstRejectIndex = -1;

  for (const [i, t] of tasks.entries()) {
    const cand = [...accepted, t];
    const f = checkFeasible(cand, capacity);
    if (f.feasible) {
      accepted.push(t);
      continue;
    }

    const kinds = [];
    if (windowOutside(t, capacity)) kinds.push('out-of-range');
    if (!f.slotOk && !windowOutside(t, capacity)) kinds.push('no-capacity');
    if (!f.budgetOk) kinds.push('budget');

    const parts = [];
    if (kinds.includes('out-of-range')) {
      parts.push(`窗口 [${t.ready}, ${t.deadline}] 与 horizon [0, ${capacity.slots - 1}] 无交集`);
    }
    if (kinds.includes('no-capacity')) {
      const [iv] = hallViolations(cand, capacity, { top: 1 });
      parts.push(
        iv
          ? `槽位 ${iv.from}..${iv.to} 容量 ${iv.capacity} < 需求 ${iv.demand}（超额 ${iv.excess}）`
          : '容量不足（未定位到单一区间）',
      );
    }
    if (kinds.includes('budget')) {
      parts.push(`合计代价 ${f.cost} 超出预算 ${capacity.budget}`);
    }

    if (firstRejectIndex < 0) firstRejectIndex = i;
    rejected.push({ id: t.id, kinds, message: parts.join('；') });
  }

  return {
    n: tasks.length,
    accepted,
    rejected,
    firstRejectIndex,
    acceptRate: tasks.length === 0 ? 0 : accepted.length / tasks.length,
  };
}

/**
 * 每个槽位还能再塞几条（余量）。
 *
 * 注意这**不是**"还能再加多少任务"：一条任务的窗口可能跨多个槽位，
 * 能不能加取决于所有相关槽位的最小余量，以及它自己的 cost 是否还在预算内。
 * 所以这里只报每槽余量，不合成一个数字 —— 合成出来的数字会骗人。
 */
export function slotSlack(tasks, capacity) {
  const f = checkFeasible(tasks, capacity);
  const slack = f.schedule.slots.map((s) => ({ slot: s.slot, cap: s.cap, used: s.tasks.length, slack: s.slack }));
  return {
    slack,
    tightest: slack.reduce((m, x) => (x.slack < m.slack ? x : m), slack[0]),
    budgetLeft: capacity.budget === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : capacity.budget - f.cost,
  };
}
