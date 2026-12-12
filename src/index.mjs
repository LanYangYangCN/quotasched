/**
 * index.mjs —— 公开 API。数量由 README 声明，对账脚本会实跑 import 核对。
 */

export { TASK_FIELDS, normalizeTask, normalizeCapacity, normalizeTasks, capAt, totalCost } from './tasks.mjs';

export { edfSchedule, checkFeasible } from './schedule.mjs';

export { hallViolations, minimalConflictCore, suggestRemoval, diagnose } from './diagnose.mjs';

export { admitAll, slotSlack } from './admit.mjs';

export { renderCheck, renderPlan, renderAdmit } from './report.mjs';

export { VERSION, parseArgs, requireValues, readTasks, checkExitCode, admitExitCode, main } from './cli.mjs';
