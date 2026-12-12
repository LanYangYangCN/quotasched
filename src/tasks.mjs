/**
 * tasks.mjs —— 纯叶子模块：零内部 import。
 *
 * 输入形状的唯一定义处。归一化只做三件事：补默认值、校验、把 cap 统一成函数。
 * **不做任何裁剪**：窗口越界的任务不在这里丢弃，留给可行性判定去报
 * `out-of-range` —— 静默丢掉一条任务，等于把"排不下"伪装成"排得下"。
 */

export const TASK_FIELDS = Object.freeze(['id', 'ready', 'deadline', 'cost']);

const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * 归一一条任务。
 *
 * `ready` / `deadline` 都是**闭区间**：任务可以落在任意槽位 s 满足
 * `ready <= s <= deadline`。这一点必须写死在文档里 —— 开闭区间搞反
 * 会让所有结论整体偏移一个槽位，而且看起来"只是差一点"。
 */
export function normalizeTask(raw, index = 0) {
  if (raw === null || typeof raw !== 'object') {
    throw new Error(`第 ${index + 1} 条任务不是对象`);
  }
  const id = typeof raw.id === 'string' && raw.id.length > 0
    ? raw.id
    : typeof raw.task === 'string' && raw.task.length > 0
      ? raw.task
      : `task-${index + 1}`;

  const ready = raw.ready === undefined ? 0 : raw.ready;
  if (!isInt(ready) || ready < 0) throw new Error(`任务 ${id} 的 ready 必须是非负整数，收到 ${JSON.stringify(raw.ready)}`);

  if (raw.deadline === undefined) throw new Error(`任务 ${id} 缺 deadline（必填，闭区间上界）`);
  if (!isInt(raw.deadline) || raw.deadline < 0) {
    throw new Error(`任务 ${id} 的 deadline 必须是非负整数，收到 ${JSON.stringify(raw.deadline)}`);
  }
  if (raw.deadline < ready) {
    throw new Error(`任务 ${id} 的窗口为空：ready=${ready} > deadline=${raw.deadline}`);
  }

  const cost = raw.cost === undefined ? 0 : raw.cost;
  if (!isNum(cost) || cost < 0) throw new Error(`任务 ${id} 的 cost 必须是非负数，收到 ${JSON.stringify(raw.cost)}`);

  return { id, ready, deadline: raw.deadline, cost };
}

/**
 * 归一容量。
 *
 * `cap` 可以是标量（每槽一样）或数组（逐槽不同）。逐槽不同是必需的：
 * 真实的速率限制几乎从来不是平的（夜间低、整点高峰）。
 */
export function normalizeCapacity(raw) {
  if (raw === null || typeof raw !== 'object') throw new Error('容量配置必须是对象');

  const slots = raw.slots;
  if (!isInt(slots) || slots < 1) throw new Error(`slots 必须是正整数，收到 ${JSON.stringify(raw.slots)}`);

  let cap;
  if (raw.cap === undefined) {
    cap = new Array(slots).fill(1);
  } else if (Array.isArray(raw.cap)) {
    if (raw.cap.length !== slots) {
      throw new Error(`cap 数组长度 ${raw.cap.length} 与 slots ${slots} 不一致`);
    }
    for (const [i, v] of raw.cap.entries()) {
      if (!isInt(v) || v < 0) throw new Error(`cap[${i}] 必须是非负整数，收到 ${JSON.stringify(v)}`);
    }
    cap = [...raw.cap];
  } else {
    if (!isInt(raw.cap) || raw.cap < 0) throw new Error(`cap 必须是非负整数，收到 ${JSON.stringify(raw.cap)}`);
    cap = new Array(slots).fill(raw.cap);
  }

  // 用 Infinity 当"无预算"的哨兵，但校验函数用的是 Number.isFinite —— 它恰好对
  // Infinity 返回 false。所以必须先放行哨兵再校验，否则默认值会被自己的校验拦住。
  const budget = raw.budget === undefined ? Number.POSITIVE_INFINITY : raw.budget;
  if (budget !== Number.POSITIVE_INFINITY && (!isNum(budget) || budget < 0)) {
    throw new Error(`budget 必须是非负数，收到 ${JSON.stringify(raw.budget)}`);
  }

  return { slots, cap, budget, capTotal: cap.reduce((a, b) => a + b, 0) };
}

/** 槽位 s 的容量。越界返回 0（不是 undefined —— undefined 会让比较静默变成 false）。 */
export function capAt(capacity, slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= capacity.slots) return 0;
  return capacity.cap[slot];
}

/** 总代价。 */
export function totalCost(tasks) {
  let sum = 0;
  for (const t of tasks) sum += t.cost;
  return sum;
}

/** 归一 + 校验一整个任务集，报错带行号。 */
export function normalizeTasks(rawList) {
  if (!Array.isArray(rawList)) throw new Error('任务集必须是数组');
  const out = rawList.map((r, i) => normalizeTask(r, i));
  // id 必须唯一：最小阻塞集按 id 删除，重复 id 会一次删掉两条，得到错的结论。
  const seen = new Set();
  for (const t of out) {
    if (seen.has(t.id)) throw new Error(`任务 id 重复: ${t.id}（id 必须唯一，否则按 id 删除会误删）`);
    seen.add(t.id);
  }
  return out;
}
