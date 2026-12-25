import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isParsedSchedule,
  isScheduledMission,
  isSchedulerMissionId,
  isSchedulerTarget,
  parseScheduledMissionList,
} from '../src/schedulerUi.ts';

test('scheduler validators match exact Rust ParsedSchedule and ScheduledMission shapes', () => {
  const schedule = {
    raw: 'weekly on monday 10:00',
    kind: 'weekly',
    intervalSecs: 604800,
    hour: 10,
    minute: 0,
    weekday: 'monday',
    summary: 'Every monday at 10:00 UTC',
  };
  assert.equal(isParsedSchedule(schedule), true);
  // Numeric weekday from old PR #213 must be rejected.
  assert.equal(isParsedSchedule({ ...schedule, weekday: 1 }), false);
  assert.equal(isParsedSchedule({ ...schedule, weekday: 'funday' }), false);

  const mission = {
    id: 'weekly-eval',
    name: 'Weekly eval sweep',
    prompt: 'Run evals self-check and post summary',
    schedule,
    target: 'relay:general',
    paused: false,
    nextRunMs: 1735100000000,
    updatedAt: 1735000000000,
  };
  assert.equal(isScheduledMission(mission), true);
  assert.deepEqual(parseScheduledMissionList([mission]), [mission]);
  assert.equal(isScheduledMission({ ...mission, target: 'shell:rm' }), false);
  assert.equal(isSchedulerMissionId('bad id!'), false);
  assert.equal(isSchedulerTarget('job_queue'), true);
  assert.equal(isSchedulerTarget('notification'), true);
});
