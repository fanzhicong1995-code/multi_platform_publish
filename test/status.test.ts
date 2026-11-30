import assert from 'node:assert/strict';
import test from 'node:test';

import { aggregateJobStatus } from '../server/status.ts';

test('汇总任务状态时不把未成功叫作部分完成', () => {
  assert.equal(aggregateJobStatus(['published', 'published']), 'published');
  assert.equal(aggregateJobStatus(['not_configured', 'not_configured']), 'not_configured');
  assert.equal(aggregateJobStatus(['needs_login', 'needs_login']), 'needs_login');
  assert.equal(aggregateJobStatus(['needs_login', 'failed']), 'failed');
  assert.equal(aggregateJobStatus(['published', 'needs_login']), 'partial');
  assert.equal(aggregateJobStatus(['failed', 'failed']), 'failed');
  assert.equal(aggregateJobStatus(['failed', 'not_configured']), 'failed');
  assert.equal(aggregateJobStatus(['published', 'failed']), 'partial');
  assert.equal(aggregateJobStatus(['published', 'not_configured']), 'partial');
  assert.equal(aggregateJobStatus(['scheduled', 'scheduled']), 'scheduled');
  assert.equal(aggregateJobStatus(['pending']), 'pending');
  assert.equal(aggregateJobStatus(['publishing', 'pending']), 'publishing');
  assert.equal(aggregateJobStatus(['cancelled', 'cancelled']), 'cancelled');
  assert.equal(aggregateJobStatus(['published', 'scheduled']), 'pending');
  assert.equal(aggregateJobStatus([]), 'failed');
});
