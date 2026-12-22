import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from './imtinan-logic.ts';

test('createInitialState creates 4 specialized core habits without punishments', () => {
  const now = new Date(2026, 11, 13, 14, 0, 0).getTime();
  const state = L.createInitialState(now);

  assert.equal(state.habits.length, 4);
  assert.deepEqual(
    state.habits.map((h) => h.type),
    ['study', 'coffee', 'water', 'sleep']
  );
  assert.equal(state.habits.find((h) => h.type === 'study')?.status, 'idle');
  assert.equal(state.habits.find((h) => h.type === 'sleep')?.targetTime, '01:30');
  assert.equal(state.habits.find((h) => h.type === 'sleep')?.minSleepHours, 8);
});

test('Water: hourly cycle increments cupsToday, warns in last 10m, and restarts on expiry', () => {
  const now = 1_700_000_000_000;
  const tpl = L.CORE_HABIT_TEMPLATES.find((t) => t.id === 'water')!;
  let water = L.createHabit(tpl, now);

  let ev = L.evaluateHabit(water, now + 1000);
  assert.equal(ev.phase, 'active');

  ev = L.evaluateHabit(water, (water.targetTimestamp ?? 0) - 9 * 60 * 1000);
  assert.equal(ev.phase, 'warning');
  assert.equal(ev.isWarning, true);

  const clickAt = now + 20 * 60 * 1000;
  water = L.completeWaterCup(water, clickAt);
  assert.equal(water.cupsToday, 1);
  assert.equal(water.targetTimestamp, clickAt + 60 * 60 * 1000);

  const expiredAt = (water.targetTimestamp ?? 0) + 500;
  assert.equal(L.evaluateHabit(water, expiredAt).phase, 'expired');
  water = L.resetWaterCycle(water, expiredAt);
  assert.equal(water.targetTimestamp, expiredAt + 60 * 60 * 1000);
});

test('Coffee: daily 06:00-18:00 window, 17:50 warning, 1 cup/day limit, closed outside window', () => {
  const at0530 = new Date(2026, 11, 13, 5, 30, 0).getTime();
  const at0600 = new Date(2026, 11, 13, 6, 0, 0).getTime();
  const at1400 = new Date(2026, 11, 13, 14, 0, 0).getTime();
  const at1750 = new Date(2026, 11, 13, 17, 50, 0).getTime();
  const at1805 = new Date(2026, 11, 13, 18, 5, 0).getTime();

  const state = L.createInitialState(at1400);
  const coffee = state.habits.find((h) => h.type === 'coffee')!;
  assert.equal(coffee.startTime, '06:00');
  assert.equal(coffee.targetTime, '18:00');

  // Before 06:00 AM -> closed
  assert.equal(L.evaluateHabit(coffee, at0530).phase, 'expired');
  assert.equal(L.evaluateHabit(coffee, at0530).isOutsideWindow, true);
  const tooEarly = L.logDailyCoffee(coffee, at0530);
  assert.equal(tooEarly.ok, false);
  if (!tooEarly.ok) assert.equal(tooEarly.reason, 'outside_window');

  // At 06:00 AM -> open & active
  assert.equal(L.evaluateHabit(coffee, at0600).phase, 'active');

  // At 17:50 (10m before 18:00) -> warning
  assert.equal(L.evaluateHabit(coffee, at1750).phase, 'warning');

  // After 18:00 -> closed
  assert.equal(L.evaluateHabit(coffee, at1805).phase, 'expired');
  const tooLate = L.logDailyCoffee(coffee, at1805);
  assert.equal(tooLate.ok, false);
  if (!tooLate.ok) assert.equal(tooLate.reason, 'outside_window');

  // Inside window -> succeeds once, blocks second cup
  const first = L.logDailyCoffee(coffee, at1400);
  assert.equal(first.ok, true);
  assert.equal(first.habit.cupsToday, 1);
  assert.equal(first.habit.status, 'completed');

  const second = L.logDailyCoffee(first.habit, at1400 + 5000);
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.reason, 'limit_reached');
});

test('Study: starts idle, strictly locks Done until final minute, supports completion', () => {
  const now = 1_700_000_000_000;
  const tpl = L.CORE_HABIT_TEMPLATES.find((t) => t.id === 'study')!;
  let study = L.createHabit(tpl, now);

  assert.equal(L.evaluateHabit(study, now).phase, 'idle');

  study = L.startStudySession(study, now);
  let ev = L.evaluateHabit(study, now + 30 * 60 * 1000);
  assert.equal(ev.phase, 'active');
  assert.equal(ev.canCompleteNow, false);

  ev = L.evaluateHabit(study, (study.targetTimestamp ?? 0) - 45 * 1000);
  assert.equal(ev.canCompleteNow, true);

  ev = L.evaluateHabit(study, study.targetTimestamp ?? 0);
  assert.equal(ev.phase, 'auto_complete');

  study = L.completeStudySession(study, study.targetTimestamp ?? 0);
  assert.equal(study.status, 'completed');
  assert.equal(study.sessionsToday, 1);
});

test('Sleep: Stage A warns 10m before 1:30 AM, Stage B tracks 8-hour minimum sleep', () => {
  const now = new Date(2026, 11, 13, 23, 0, 0).getTime();
  const tpl = L.CORE_HABIT_TEMPLATES.find((t) => t.id === 'sleep')!;
  let sleep = L.createHabit(tpl, now);

  const at0115 = new Date(2026, 11, 14, 1, 15, 0).getTime();
  assert.equal(L.evaluateHabit(sleep, at0115).phase, 'active');

  const at0120 = new Date(2026, 11, 14, 1, 20, 0).getTime();
  assert.equal(L.evaluateHabit(sleep, at0120).phase, 'warning');

  sleep = L.startSleepDuration(sleep, at0120);
  assert.equal(sleep.stage, 'sleeping');

  const at0720 = at0120 + 6 * 3600 * 1000;
  let ev = L.evaluateHabit(sleep, at0720);
  assert.equal(ev.phase, 'sleeping');
  assert.equal(ev.goalReached, false);

  const at0920 = at0120 + 8 * 3600 * 1000;
  ev = L.evaluateHabit(sleep, at0920);
  assert.equal(ev.goalReached, true);

  sleep = L.completeSleepGoal(sleep, at0920);
  assert.equal(sleep.stage, 'completed');
  assert.equal(sleep.status, 'completed');
});

test('Daily rollover preserves overnight sleeping stage while resetting daily counters', () => {
  const evening = new Date(2026, 11, 13, 23, 30, 0).getTime();
  const state = L.createInitialState(evening);
  state.habits = state.habits.map((h) => {
    if (h.type === 'water') return { ...h, cupsToday: 5 };
    if (h.type === 'sleep') return L.startSleepDuration(h, evening);
    return h;
  });

  const nextMorning = new Date(2026, 11, 14, 7, 0, 0).getTime();
  const rolled = L.applyDailyRollover(state, nextMorning);
  assert.equal(rolled.habits.find((h) => h.type === 'water')?.cupsToday, 0);
  assert.equal(rolled.habits.find((h) => h.type === 'sleep')?.stage, 'sleeping');
});
