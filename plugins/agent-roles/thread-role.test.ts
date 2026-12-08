import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INSTRUCTION_BUDGET,
  makeThreadRoles,
  metadataInitialRoleSlug,
  metadataRoleSlug,
  roleBriefing,
  roleMetadata,
  taskContextNote,
} from './thread-role.ts';

const ROLES = {
  reviewer: { slug: 'reviewer', name: 'Reviewer' },
  analyst: { slug: 'analyst', name: 'Analyst' },
} as Record<string, { slug: string; name: string }>;

function rolesWith(metadata: Record<string, Record<string, unknown>>, unreadable = new Set<string>()) {
  return makeThreadRoles({
    roleBySlug: (slug) => ROLES[slug] ?? null,
    spawned: (threadId) => (threadId.startsWith('spawned') ? { roleSlug: 'reviewer', taskKey: 'AG-1' } : null),
    metadata: async (threadId) => { if (unreadable.has(threadId)) throw new Error('gone'); return metadata[threadId] ?? {}; },
  });
}

test('active role tracks metadata changes while initialRole stays frozen for cache stability', async () => {
  const roles = rolesWith({
    'spawned-switched': roleMetadata({ id: 'r2', slug: 'analyst', name: 'Analyst', color: 'blue' }, { initialRoleSlug: 'reviewer' }),
    'spawned-seeded': roleMetadata({ id: 'r1', slug: 'reviewer', name: 'Reviewer', color: 'violet' }, { initialRoleSlug: 'reviewer', taskKey: 'AG-1' }),
    'picked-new': roleMetadata({ id: 'r2', slug: 'analyst', name: 'Analyst', color: 'blue' }, { initialRoleSlug: 'analyst' }),
    'plain-added-later': roleMetadata({ id: 'r2', slug: 'analyst', name: 'Analyst', color: 'blue' }, { initialRoleSlug: '' }),
  });

  // Spawned as reviewer, switched mid-thread to analyst: active is analyst, boot-time stays reviewer.
  assert.deepEqual(await roles.lookup('spawned-switched'), {
    role: ROLES.analyst,
    initialRole: ROLES.reviewer,
    initialRoleSlug: 'reviewer',
    taskKey: 'AG-1',
  });
  // Spawned as reviewer, unchanged.
  assert.deepEqual(await roles.lookup('spawned-seeded'), {
    role: ROLES.reviewer,
    initialRole: ROLES.reviewer,
    initialRoleSlug: 'reviewer',
    taskKey: 'AG-1',
  });
  // Legacy spawned thread with no metadata falls back to spawn record.
  assert.deepEqual(await roles.lookup('spawned-no-metadata'), {
    role: ROLES.reviewer,
    initialRole: ROLES.reviewer,
    initialRoleSlug: 'reviewer',
    taskKey: 'AG-1',
  });
  // New thread started via Role Picker as analyst: both active and initial are analyst.
  assert.deepEqual(await roles.lookup('picked-new'), {
    role: ROLES.analyst,
    initialRole: ROLES.analyst,
    initialRoleSlug: 'analyst',
    taskKey: null,
  });
  // Plain thread given a role mid-thread: active is analyst, initial stays null ("").
  assert.deepEqual(await roles.lookup('plain-added-later'), {
    role: ROLES.analyst,
    initialRole: null,
    initialRoleSlug: '',
    taskKey: null,
  });
  // Plain thread never given a role.
  assert.deepEqual(await roles.lookup('plain'), {
    role: null,
    initialRole: null,
    initialRoleSlug: '',
    taskKey: null,
  });
  // Unreadable metadata falls back to spawn record.
  assert.deepEqual(await rolesWith({}, new Set(['spawned-x'])).lookup('spawned-x'), {
    role: ROLES.reviewer,
    initialRole: ROLES.reviewer,
    initialRoleSlug: 'reviewer',
    taskKey: 'AG-1',
  });
  // Synchronous resolve matches async lookup.
  assert.deepEqual(
    roles.resolve('spawned-switched', roleMetadata({ id: 'r2', slug: 'analyst', name: 'Analyst', color: 'blue' }, { initialRoleSlug: 'reviewer' })),
    { role: ROLES.analyst, initialRole: ROLES.reviewer, initialRoleSlug: 'reviewer', taskKey: 'AG-1' },
  );
});

test('clearing a role clears active role while preserving initialRole and taskKey', async () => {
  const roles = rolesWith({
    'spawned-cleared': roleMetadata(null, { initialRoleSlug: 'reviewer' }),
    'spawned-legacy-cleared': roleMetadata(null),
  });
  assert.deepEqual(roleMetadata(null), { roleId: '', roleSlug: '', roleName: '', roleColor: '' });
  assert.equal(metadataRoleSlug(roleMetadata(null)), '');
  assert.equal(metadataRoleSlug({}), undefined);
  assert.equal(metadataRoleSlug({ roleSlug: 7 }), undefined);
  assert.equal(metadataInitialRoleSlug(roleMetadata(null, { initialRoleSlug: '' })), '');
  assert.equal(metadataInitialRoleSlug(roleMetadata(null)), undefined);
  assert.deepEqual(await roles.lookup('spawned-cleared'), {
    role: null,
    initialRole: ROLES.reviewer,
    initialRoleSlug: 'reviewer',
    taskKey: 'AG-1',
  });
  assert.deepEqual(await roles.lookup('spawned-legacy-cleared'), {
    role: null,
    initialRole: ROLES.reviewer,
    initialRoleSlug: 'reviewer',
    taskKey: 'AG-1',
  });
});

test('an unknown role slug in metadata means no active role', async () => {
  assert.deepEqual(await rolesWith({ 'spawned-gone': { roleSlug: 'deleted', initialRoleSlug: 'reviewer' } }).lookup('spawned-gone'), {
    role: null,
    initialRole: ROLES.reviewer,
    initialRoleSlug: 'reviewer',
    taskKey: 'AG-1',
  });
});

test('roleBriefing is pure, cache-stable (no taskKey or ::agent-role directive), and respects the 32,000-char budget', () => {
  assert.equal(INSTRUCTION_BUDGET, 32_000);
  const role = { slug: 'reviewer', name: 'Reviewer', description: 'Finds bugs.', instructions: 'Review.' };
  const short = roleBriefing(role);
  assert.equal(short.truncated, false);
  assert.equal(short.text, '# Your role: Reviewer\nFinds bugs.\n\nReview.');
  assert.doesNotMatch(short.text, /::agent-role/);
  assert.equal(short.room, INSTRUCTION_BUDGET - short.text.length + 'Review.'.length);

  const noDesc = roleBriefing({ ...role, description: '' });
  assert.equal(noDesc.text, '# Your role: Reviewer\n\nReview.');

  const exact = roleBriefing({ ...role, instructions: 'x'.repeat(short.room) });
  assert.equal(exact.truncated, false);
  assert.equal(exact.text.length, INSTRUCTION_BUDGET);

  const over = roleBriefing({ ...role, instructions: 'x'.repeat(short.room + 1) });
  assert.equal(over.truncated, true);
  assert.ok(over.text.length <= INSTRUCTION_BUDGET);
  assert.ok(over.text.endsWith('\n[…truncated]'));

  assert.match(taskContextNote('AG-1'), /You are working on task AG-1/);
});
