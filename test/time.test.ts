import assert from 'node:assert/strict';
import test from 'node:test';

import { formatShanghai, formatShanghaiInput, shanghaiLocalToUtcIso } from '../server/time.ts';

test('北京时间墙钟与 UTC 互相转换', () => {
  assert.equal(shanghaiLocalToUtcIso('2026-11-30T00:30'), '2026-11-29T16:30:00.000Z');
  assert.equal(shanghaiLocalToUtcIso('2026-11-30T08:00'), '2026-11-30T00:00:00.000Z');
  assert.equal(formatShanghai('2026-11-29T16:30:00.000Z'), '2026-11-30 00:30:00');
  assert.equal(formatShanghaiInput(new Date('2026-11-29T16:30:00.000Z')), '2026-11-30T00:30');
});

test('拒绝不存在的日历时间', () => {
  assert.equal(shanghaiLocalToUtcIso('2026-02-31T12:00'), null);
  assert.equal(shanghaiLocalToUtcIso('2026-11-30T24:00'), null);
  assert.equal(shanghaiLocalToUtcIso('2026-11-30 12:00'), null);
  assert.equal(shanghaiLocalToUtcIso('2026-11-30T12:00:00'), null);
});
