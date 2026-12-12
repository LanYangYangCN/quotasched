import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeTask,
  normalizeCapacity,
  normalizeTasks,
  capAt,
  totalCost,
  TASK_FIELDS,
} from '../src/tasks.mjs';

test('normalizeTask: 默认值 —— ready=0，cost=0', () => {
  const t = normalizeTask({ id: 'a', deadline: 3 });
  assert.equal(t.ready, 0);
  assert.equal(t.cost, 0);
  assert.equal(t.deadline, 3);
  assert.equal(t.id, 'a');
});

test('normalizeTask: 缺 id 时用 task-<n> 兜底', () => {
  assert.equal(normalizeTask({ deadline: 1 }, 4).id, 'task-5');
  assert.equal(normalizeTask({ task: 'x', deadline: 1 }, 0).id, 'x');
});

test('normalizeTask: deadline 必填', () => {
  assert.throws(() => normalizeTask({ id: 'a' }), /缺 deadline/);
});

test('normalizeTask: 窗口为空要报错，不能当成"排不下"', () => {
  assert.throws(() => normalizeTask({ id: 'a', ready: 5, deadline: 3 }), /窗口为空/);
});

test('normalizeTask: ready 必须是整数且非负', () => {
  assert.throws(() => normalizeTask({ id: 'a', ready: -1, deadline: 3 }), /ready 必须是非负整数/);
  assert.throws(() => normalizeTask({ id: 'a', ready: 1.5, deadline: 3 }), /ready 必须是非负整数/);
  assert.throws(() => normalizeTask({ id: 'a', ready: '1', deadline: 3 }), /ready 必须是非负整数/);
});

test('normalizeTask: cost 必须是非负数', () => {
  assert.throws(() => normalizeTask({ id: 'a', deadline: 1, cost: -5 }), /cost 必须是非负数/);
  assert.throws(() => normalizeTask({ id: 'a', deadline: 1, cost: '5' }), /cost 必须是非负数/);
});

test('normalizeTasks: id 重复直接报错（否则按 id 删除会误删）', () => {
  assert.throws(
    () => normalizeTasks([{ id: 'a', deadline: 1 }, { id: 'a', deadline: 2 }]),
    /id 重复/,
  );
});

test('normalizeCapacity: cap 标量 → 逐槽展开', () => {
  const c = normalizeCapacity({ slots: 3, cap: 2 });
  assert.deepEqual(c.cap, [2, 2, 2]);
  assert.equal(c.capTotal, 6);
  assert.equal(c.budget, Number.POSITIVE_INFINITY);
});

test('normalizeCapacity: cap 缺省是每槽 1', () => {
  assert.deepEqual(normalizeCapacity({ slots: 2 }).cap, [1, 1]);
});

test('normalizeCapacity: cap 数组长度必须与 slots 一致', () => {
  assert.throws(() => normalizeCapacity({ slots: 3, cap: [1, 1] }), /长度 2 与 slots 3 不一致/);
});

test('normalizeCapacity: cap 数组里的元素也要校验', () => {
  assert.throws(() => normalizeCapacity({ slots: 2, cap: [1, -1] }), /cap\[1\] 必须是非负整数/);
});

test('normalizeCapacity: slots 必须是正整数', () => {
  assert.throws(() => normalizeCapacity({ slots: 0 }), /slots 必须是正整数/);
  assert.throws(() => normalizeCapacity({}), /slots 必须是正整数/);
});

test('capAt: 越界返回 0，不返回 undefined', () => {
  const c = normalizeCapacity({ slots: 2, cap: 3 });
  assert.equal(capAt(c, 0), 3);
  assert.equal(capAt(c, -1), 0);
  assert.equal(capAt(c, 2), 0);
  // 返回 undefined 会让 `picked.length < cap` 静默变成 false，排布静默变空
  assert.equal(typeof capAt(c, 99), 'number');
});

test('totalCost: 求和', () => {
  assert.equal(totalCost([{ cost: 1 }, { cost: 2.5 }]), 3.5);
  assert.equal(totalCost([]), 0);
});

test('TASK_FIELDS 就是输入格式的字段表', () => {
  assert.deepEqual([...TASK_FIELDS], ['id', 'ready', 'deadline', 'cost']);
});
