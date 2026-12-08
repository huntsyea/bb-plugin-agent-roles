import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakePluginHost } from '@get-bb/plugin-sdk/testing';
import plugin from './server.ts';
import { route, matches, decorate } from './submit-bridge.ts';

const role = { id: 'r1', slug: 'qa', name: 'QA', description: 'Checks', instructions: 'Check the acceptance criteria.', color: 'gray' };

function setup(companion = true) {
  const writes: Array<Record<string, any>> = [];
  const rpcCalls: Array<{ pluginId: string; method: string; input: unknown }> = [];
  const metadataByPlugin = new Map<string, Record<string, unknown>>([
    ['agent-roles', { roleSlug: 'qa', initialRoleSlug: 'qa' }],
    ['role-picker', {}],
  ]);
  const host = createFakePluginHost({
    pluginId: 'role-picker',
    sdk: {
      plugins: {
        list: () => ({ plugins: companion ? [{ id: 'agent-roles', enabled: true, status: 'running' }] : [] }),
        callRpc: (args: any) => {
          rpcCalls.push({ pluginId: args.pluginId, method: args.method, input: args.input });
          if (args.method === 'roles_list') return { roles: [role] };
          if (args.method === 'thread_role_set') {
            const existing = metadataByPlugin.get('agent-roles') ?? {};
            const initialRoleSlug = typeof existing.initialRoleSlug === 'string' ? existing.initialRoleSlug : '';
            metadataByPlugin.set('agent-roles', { roleSlug: args.input.roleSlug ?? '', initialRoleSlug });
            return { ok: true, initialRoleSlug };
          }
          if (args.method === 'thread_role') return null;
          throw new Error(`unexpected rpc ${args.method}`);
        },
      },
      threads: {
        getPluginMetadata: (args: any) => metadataByPlugin.get(args.pluginId) ?? {},
        updatePluginMetadata: (args: any) => {
          writes.push(args);
          const next = { ...(metadataByPlugin.get(args.pluginId) ?? {}), ...args.set };
          metadataByPlugin.set(args.pluginId, next);
          return next;
        },
      },
    } as any,
  });
  plugin(host.bb);
  const configure = (pluginMetadata: Record<string, unknown>) => host.harness.resolveAgentConfiguration({
    pluginMetadata,
    thread: { id: 't1', title: null, parentThreadId: null, sourceThreadId: null },
    project: { id: 'p1', kind: 'standard', name: 'Test', gitRemoteUrl: null },
    environment: { id: 'e1', name: null, path: null },
  } as any);
  return { ...host, writes, rpcCalls, metadataByPlugin, configure };
}

test('new thread preparation uses system-prompt metadata with zero user-turn duplication', async () => {
  const { harness, writes } = setup(true);
  try {
    const sharedPlan: any = await harness.callRpc('prepare', { threadId: null, roleSlug: 'shared:qa' });
    assert.deepEqual(sharedPlan, {
      kind: 'new-thread',
      originPluginId: 'agent-roles',
      metadata: { roleId: 'r1', roleSlug: 'qa', roleName: 'QA', roleColor: 'gray', initialRoleSlug: 'qa' },
    });
    const noopPlan: any = await harness.callRpc('prepare', { threadId: null, roleSlug: null });
    assert.deepEqual(noopPlan, { kind: 'noop' });
    assert.equal(writes.length, 0);
  } finally { await harness.dispose(); }
});

test('existing thread prepare is side-effect-free; commit updates companion via thread_role_set and preserves initialRoleSlug', async () => {
  const { harness, writes, rpcCalls, metadataByPlugin } = setup(true);
  try {
    const transition: any = await harness.callRpc('prepare', { threadId: 'current', roleSlug: 'shared:qa' });
    assert.equal(transition.kind, 'transition');
    assert.match(transition.context, /Check the acceptance criteria/);
    assert.equal(writes.length, 0, 'prepare must not mutate metadata before send succeeds');

    // Commit after send succeeds: updates agent-roles via thread_role_set and writes role-picker metadata with frozen initialRoleSlug.
    await harness.callRpc('commit', { threadId: 'current', roleSlug: 'shared:qa' });
    assert.ok(rpcCalls.some(c => c.pluginId === 'agent-roles' && c.method === 'thread_role_set' && (c.input as any).roleSlug === 'qa'));
    assert.deepEqual(writes.at(-1), {
      threadId: 'current',
      pluginId: 'role-picker',
      set: { roleId: 'r1', roleSlug: 'shared:qa', roleName: 'QA', roleColor: 'gray', initialRoleSlug: '' },
    });

    // Clearing a role returns a clear transition and commits empty roleSlug while preserving initialRoleSlug.
    const cleared: any = await harness.callRpc('prepare', { threadId: 'current', roleSlug: null });
    assert.equal(cleared.kind, 'transition');
    assert.match(cleared.context, /cleared the specialist role/);
    await harness.callRpc('commit', { threadId: 'current', roleSlug: null });
    assert.equal(metadataByPlugin.get('agent-roles')?.roleSlug, '');
    assert.equal(metadataByPlugin.get('agent-roles')?.initialRoleSlug, 'qa');
    assert.deepEqual(await harness.callRpc('current', { threadId: 'current' }), { roleSlug: null });
  } finally { await harness.dispose(); }
});

test('standalone local presets inject turn-1 system prompt via bb.agents.configure and stay cache-stable on switch', async () => {
  const { harness, writes, configure } = setup(false);
  try {
    const list: any = await harness.callRpc('roles', null);
    assert.equal(list.roles.length, 6);

    const newPlan: any = await harness.callRpc('prepare', { threadId: null, roleSlug: 'local-reviewer' });
    assert.equal(newPlan.kind, 'new-thread');
    assert.equal(newPlan.originPluginId, 'role-picker');
    assert.equal(newPlan.metadata.initialRoleSlug, 'local-reviewer');

    // System prompt receives the local preset briefing on turn 1.
    const turn1 = await configure(newPlan.metadata);
    assert.match(turn1.instructions ?? '', /# Your role: Reviewer/);
    assert.match(turn1.instructions ?? '', /Review for correctness/);

    // Mid-thread switch preserves initialRoleSlug so cold resume keeps identical system prompt.
    const switchedMeta = { ...newPlan.metadata, roleId: 'local-qa', roleSlug: 'local-qa', roleName: 'QA' };
    const afterSwitch = await configure(switchedMeta);
    assert.equal(afterSwitch.instructions, turn1.instructions);

    // Plain thread given a local preset mid-thread (initialRoleSlug: "") stays null in system prompt.
    const addedLater = await configure({ roleId: 'local-qa', roleSlug: 'local-qa', roleName: 'QA', roleColor: 'amber', initialRoleSlug: '' });
    assert.equal(addedLater.instructions, null);

    // Shared Agent Roles metadata never double-injects from role-picker.
    const sharedMeta = await configure({ roleId: 'r1', roleSlug: 'shared:qa', roleName: 'QA', roleColor: 'gray', initialRoleSlug: 'shared:qa' });
    assert.equal(sharedMeta.instructions, null);

    // Invalid shared role fails closed without writes.
    await assert.rejects(harness.callRpc('prepare', { threadId: 'current', roleSlug: 'shared:qa' }), /unavailable/);
    assert.equal(writes.length, 0);
  } finally { await harness.dispose(); }
});

test('only same-origin native create/send endpoints are decorated', () => {
  assert.deepEqual(route('/api/v1/threads/t1/send', 'https://bb.test', 'POST'), { threadId: 't1' });
  assert.deepEqual(route('/api/v1/threads', 'https://bb.test', 'POST'), { threadId: null });
  for (const url of ['https://evil.test/api/v1/threads', '/api/v1/threads/t1/retry', '/api/v1/plugins/role-picker/rpc/prepare']) {
    assert.equal(route(url, 'https://bb.test', 'POST'), null);
  }
  assert.equal(route('/api/v1/threads', 'https://bb.test', 'GET'), null);
});

test('new composer matching excludes unrelated projects, forks, plugins and drafts', () => {
  const selection = { roleSlug: 'qa', threadId: null, projectId: 'p1', text: 'Hello' };
  const body = { projectId: 'p1', origin: 'web', input: [{ type: 'text', text: 'Hello' }] };
  assert.equal(matches(selection, null, body), true);
  for (const patch of [{ projectId: 'p2' }, { origin: 'plugin' }, { parentThreadId: 't1' }, { input: [{ type: 'text', text: 'Other' }] }]) {
    assert.equal(matches(selection, null, { ...body, ...patch }), false);
  }
});

test('decorate handles new-thread (system-prompt metadata only), transition (one-shot agent-only block), and noop cleanly', () => {
  const input = [{ type: 'text', text: 'Hello', mentions: [{ start: 0, end: 5, resource: { kind: 'file', path: 'a' } }] }, { type: 'localFile', path: '/tmp/a' }];
  const original = { input, projectId: 'p1', model: 'model', environment: { type: 'reuse', environmentId: 'e1' }, sendAt: 123, mode: 'queue' };

  const newThread = decorate(original, {
    kind: 'new-thread',
    originPluginId: 'agent-roles',
    metadata: { roleId: 'r1', roleSlug: 'qa', roleName: 'QA', roleColor: 'gray', initialRoleSlug: 'qa' },
  });
  assert.equal(newThread.origin, 'plugin');
  assert.equal(newThread.originPluginId, 'agent-roles');
  assert.deepEqual((newThread.pluginMetadata as any).initialRoleSlug, 'qa');
  assert.deepEqual(newThread.input, input, 'new-thread must NOT append duplicate agent-only text to turn 1');
  for (const key of ['projectId', 'model', 'environment', 'sendAt', 'mode']) assert.deepEqual(newThread[key], original[key as keyof typeof original]);

  const transition = decorate(original, { kind: 'transition', context: 'Switch role.' });
  assert.equal(transition.originPluginId, undefined);
  assert.equal((transition.input as any[]).length, 3);
  assert.equal((transition.input as any[])[2].visibility, 'agent-only');
  assert.equal((transition.input as any[])[2].text, 'Switch role.');
  assert.equal(input.length, 2);

  assert.equal(decorate(original, { kind: 'noop' }), original);
});

test('companion roles replace local presets in the list; existing preset threads still prepare', async () => {
  const { harness } = setup(true);
  try {
    const list: any = await harness.callRpc('roles', null);
    assert.deepEqual(list.roles.map((r: any) => [r.slug, r.name]), [['shared:qa', 'QA']]);
    const result: any = await harness.callRpc('prepare', { threadId: 'current', roleSlug: 'local-reviewer' });
    assert.equal(result.kind, 'transition');
    assert.match(result.context, /Review for correctness/);
  } finally { await harness.dispose(); }
});

test('an unhealthy companion does not hide the independent preset list', async () => {
  const host = createFakePluginHost({
    pluginId: 'role-picker',
    sdk: { plugins: { list: () => ({ plugins: [{ id: 'agent-roles', enabled: true, status: 'running' }] }), callRpc: () => { throw new Error('Companion unavailable'); } } },
  });
  try {
    plugin(host.bb);
    const result: any = await host.harness.callRpc('roles', null);
    assert.equal(result.roles.length, 6);
    await assert.rejects(host.harness.callRpc('prepare', { roleSlug: 'shared:qa', threadId: null }));
  } finally { await host.harness.dispose(); }
});
