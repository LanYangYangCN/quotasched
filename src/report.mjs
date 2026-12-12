/**
 * report.mjs —— 纯渲染。不做判定、不读文件、不碰退出码。
 */

const pct = (x) => `${(x * 100).toFixed(1)}%`;

/** CJK 显示宽度：`padEnd` 按 code unit 算，中文表格会歪；歪掉的表会让人看错行。 */
function displayWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    w += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60)
      ? 2
      : 1;
  }
  return w;
}
const pad = (s, n) => {
  const t = String(s);
  const w = displayWidth(t);
  return w >= n ? t : t + ' '.repeat(n - w);
};

const num = (x) => (x === Number.POSITIVE_INFINITY ? '无限制' : String(x));
const taskLine = (t) => `ready=${t.ready} deadline=${t.deadline} cost=${t.cost}`;

export function renderCheck(res) {
  const L = [];
  L.push(`[quotasched] 容量可行性 —— ${res.name}`);
  L.push('');
  L.push(`  任务          : ${res.n} 条，合计代价 ${res.cost}（预算 ${num(res.budget)}）`);
  L.push(`  容量          : ${res.slots} 个槽位，总容量 ${res.totalCap}`);
  L.push(`  结论          : ${res.feasible ? '排得下' : '**排不下**'}`);
  L.push('');

  if (res.outOfRange.length > 0) {
    L.push('  证据：窗口越界（与容量无关，改窗口才有用）');
    for (const id of res.outOfRange) L.push(`    - ${id}：窗口与 horizon [0, ${res.slots - 1}] 没有交集`);
    L.push('');
  }

  if (res.intervals.length > 0) {
    L.push('  证据：区间挤压（这是证明，不是估计）');
    for (const iv of res.intervals) {
      L.push(`    槽位 ${iv.from}..${iv.to}：${iv.demand} 条任务的窗口完全落在区间内，区间容量只有 ${iv.capacity} —— 超出 ${iv.excess}`);
      const shown = iv.tasks.slice(0, 8);
      L.push(`      ${shown.join(', ')}${iv.tasks.length > shown.length ? ` … 另 ${iv.tasks.length - shown.length} 条` : ''}`);
    }
    L.push('');
  }

  if (!res.budgetOk) {
    L.push('  证据：预算不足');
    L.push(`    合计代价 ${res.cost} > 预算 ${num(res.budget)}（超出 ${res.cost - res.budget}）`);
    L.push('');
  }

  if (res.conflict.core.length > 0) {
    const iv = res.coreIntervals[0];
    L.push(`  冲突集（这一撮任务自己就排不下：删掉其中任何一条它就散了）`);
    L.push(`    ${res.conflict.core.map((t) => t.id).join(', ')}`);
    if (iv) L.push(`    卡在：槽位 ${iv.from}..${iv.to} 需要 ${iv.demand}，容量 ${iv.capacity}`);
    L.push(`    试删 ${res.conflict.checks} 次得到。**冲突集不是删除清单** ——`);
    L.push('    它只说明问题出在这一撮，真正要删几条还得看别的任务占了多少位。');
    L.push('');
  }

  if (res.removal.removed.length > 0) {
    L.push(`  建议删除（删掉这 ${res.removal.removed.length} 条之后整批排得下）`);
    for (const r of res.removal.removed) {
      const why = r.why === 'out-of-range' ? '窗口越界' : r.why === 'budget' ? '代价最大' : `槽位 ${r.why.slice(9)} 超额`;
      L.push(`    - ${pad(r.id, 10)} ${pad(why, 16)} ${r.task ? taskLine(r.task) : ''}`);
    }
    L.push('    **贪心，不保证最少**；每一条删除都对应一个具体超额区间，可自行复核。');
    L.push('');
  }

  if (res.feasible) {
    const tight = res.schedule.slots.reduce((m, x) => (x.slack < m.slack ? x : m), res.schedule.slots[0]);
    L.push(`  用到的槽位    : ${res.schedule.usedSlots}/${res.slots}`);
    L.push(`  最紧的槽位    : 槽位 ${tight.slot}（${tight.tasks.length}/${tight.cap}，余量 ${tight.slack}）`);
    L.push(`  预算余量      : ${res.budget === Number.POSITIVE_INFINITY ? '无限制' : res.budget - res.cost}`);
  } else {
    L.push(`  排布：${res.n} 条中 ${res.n - res.schedule.unplaced.length} 条能排上，${res.schedule.unplaced.length} 条排不上`);
  }

  return L.join('\n') + '\n';
}

export function renderPlan(res) {
  const L = [];
  L.push(`[quotasched] 排布 —— ${res.name}`);
  L.push('');
  if (!res.feasible) {
    L.push('  这批任务排不下，下面是**尽力而为**的排布（不是可行解）。');
    L.push('  要看卡在哪，跑 `check`。');
    L.push('');
  }
  L.push(`  ${pad('槽位', 6)} ${pad('负载', 8)} 任务`);
  for (const s of res.schedule.slots) {
    if (s.cap === 0 && s.tasks.length === 0) continue;
    L.push(`  ${pad(s.slot, 6)} ${pad(`${s.tasks.length}/${s.cap}`, 8)} ${s.tasks.join(', ') || '—'}`);
  }
  L.push('');
  L.push(`  用到的槽位    : ${res.schedule.usedSlots}/${res.slots}`);
  L.push(`  合计代价      : ${res.cost}（预算 ${num(res.budget)}）`);
  const tight = res.schedule.slots.reduce((m, x) => (x.slack < m.slack ? x : m), res.schedule.slots[0]);
  L.push(`  最紧的槽位    : 槽位 ${tight.slot}（余量 ${tight.slack}）`);
  if (res.schedule.unplaced.length > 0) {
    L.push('');
    L.push(`  排不上 ${res.schedule.unplaced.length} 条`);
    for (const u of res.schedule.unplaced.slice(0, 10)) L.push(`    - ${u.id}：${u.reason === 'out-of-range' ? '窗口越界' : '容量不足'}`);
    if (res.schedule.unplaced.length > 10) L.push(`    … 另有 ${res.schedule.unplaced.length - 10} 条`);
  }
  return L.join('\n') + '\n';
}

export function renderAdmit(res) {
  const L = [];
  L.push(`[quotasched] 准入 —— ${res.name}`);
  L.push('');
  L.push(`  候选          : ${res.n} 条`);
  L.push(`  接受          : ${res.accepted.length} 条（${pct(res.acceptRate)}）`);
  L.push(`  拒绝          : ${res.rejected.length} 条`);
  if (res.firstRejectIndex >= 0) {
    L.push(`  第一条被拒    : 第 ${res.firstRejectIndex + 1} 条（按输入顺序，从它开始就收不下了）`);
  }
  L.push('');
  if (res.rejected.length > 0) {
    L.push('  被拒明细');
    for (const r of res.rejected) L.push(`    - ${pad(r.id, 10)} [${r.kinds.join('+')}] ${r.message}`);
    L.push('');
    L.push('  按输入顺序贪心，不是最优子集 —— 换个顺序会收下另一批任务。');
  } else if (res.n > 0) {
    L.push('  全部收下。');
  }
  return L.join('\n') + '\n';
}
