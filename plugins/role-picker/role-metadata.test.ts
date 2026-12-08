import test from 'node:test';
import assert from 'node:assert/strict';
import * as local from './role-metadata.ts';
// Tests aren't bundled, so this one may reach into the sibling plugin: Agent Roles owns the metadata & briefing format.
import * as owner from '../agent-roles/thread-role.ts';

test('Role Picker\'s copy of the Agent Roles metadata and briefing helpers matches the owner\'s', () => {
  const role = { id: 'r1', slug: 'qa', name: 'QA', color: 'amber' };
  for (const [r, opts] of [
    [role, undefined],
    [role, { initialRoleSlug: 'qa' }],
    [role, { initialRoleSlug: 'qa', taskKey: null }],
    [role, { initialRoleSlug: 'qa', taskKey: 'AG-1' }],
    [null, undefined],
    [null, { initialRoleSlug: '' }],
    [null, { initialRoleSlug: 'qa', taskKey: 'AG-1' }],
  ] as const) {
    assert.deepEqual(local.roleMetadata(r, opts), owner.roleMetadata(r, opts));
  }
  for (const metadata of [
    {},
    { roleSlug: 'qa' },
    { roleSlug: '', initialRoleSlug: 'qa' },
    { roleSlug: 'qa', initialRoleSlug: '' },
    { roleSlug: 7, initialRoleSlug: 9 },
    { roleSlug: null, initialRoleSlug: null },
    owner.roleMetadata(role, { initialRoleSlug: 'qa' }),
    owner.roleMetadata(null, { initialRoleSlug: '' }),
  ]) {
    assert.equal(local.metadataRoleSlug(metadata), owner.metadataRoleSlug(metadata));
    assert.equal(local.metadataInitialRoleSlug(metadata), owner.metadataInitialRoleSlug(metadata));
  }
  assert.equal(local.INSTRUCTION_BUDGET, owner.INSTRUCTION_BUDGET);
  const briefed = { slug: 'qa', name: 'QA', description: 'Checks.', instructions: 'Verify criteria.' };
  assert.deepEqual(local.roleBriefing(briefed), owner.roleBriefing(briefed));
  assert.deepEqual(
    Object.keys(local.roleMetadata(role, { initialRoleSlug: 'qa', taskKey: 'AG-1' })),
    Object.keys(owner.roleMetadata(role, { initialRoleSlug: 'qa', taskKey: 'AG-1' })),
  );
});
