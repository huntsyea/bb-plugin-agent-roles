import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createFakePluginHost } from '@get-bb/plugin-sdk/testing';

// Resolve the backend's bundler imports when running source with Node.
registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1)) &&
      /^\.\/[\w-]+$/.test(specifier)) {
    return nextResolve(`${specifier}.ts`, context);
  }
  return nextResolve(specifier, context);
} });
const { default: plugin, agentRoles } = await import('./server.ts');
const { memoryTasks } = await import('./memory-tasks.ts');
const { parseAgentFile, serializeAgentFile } = await import('./sync.ts');
const { route, matches, decorate, composerTargets, mountBridge, parkRole, unparkRole } = await import('./submit-bridge.ts');

const roleInput = {
  slug: 'test-reviewer', name: 'Reviewer', instructions: 'Review the change.',
  providerId: 'codex', model: 'test-model', reasoningLevel: 'high',
};

test('saved legacy and provider-defined reasoning values reach spawned threads after reload', async () => {
  const spawns: Array<Record<string, unknown>> = [];
  let host = createFakePluginHost({ pluginId: 'agent-roles',
    settings: { syncEnabled: false, syncDefaultReasoning: 'high' },
    sdk: { threads: { spawn: args => { spawns.push(args); return { id: `thread-${spawns.length}` }; } } },
  });
  try {
    await plugin(host.bb);
    const role: any = await host.harness.callRpc('roles_create', roleInput);
    const team: any = await host.harness.callRpc('teams_create', {
      slug: 'review', name: 'Review', nodes: [{ id: 'review', roleSlug: 'test-reviewer', label: 'Review', prompt: '{task}', inputs: [], final: true }],
    });
    host = await host.harness.reload(plugin);
    const sync: any = await host.harness.callRpc('sync_status');
    assert.equal(sync.enabled, false);
    const teams: any = await host.harness.callRpc('teams_list');
    assert.equal(teams.teams.find((t: any) => t.id === team.id).nodes[0].roleSlug, 'test-reviewer');
    const saved: any = await host.harness.callRpc('roles_list');
    assert.equal(saved.roles.find((r: any) => r.id === role.id).reasoningLevel, 'high');
    for (const reasoningLevel of ['high', 'adaptive', 'provider/effort-v2', null]) {
      await host.harness.callRpc('roles_update', { ...roleInput, id: role.id, reasoningLevel });
      host = await host.harness.reload(plugin);
      const listed: any = await host.harness.callRpc('roles_list');
      assert.equal(listed.roles.find((r: any) => r.id === role.id).reasoningLevel, reasoningLevel);
      await host.harness.callRpc('role_spawn', { roleSlug: 'test-reviewer', prompt: 'Review', projectId: 'project-test' });
      assert.equal(spawns.at(-1)!.reasoningLevel, reasoningLevel ?? undefined);
      assert.equal(spawns.at(-1)!.providerId, 'codex');
      assert.equal(spawns.at(-1)!.model, 'test-model');
    }
    for (const reasoningLevel of ['', 'high --full', 'high;echo', '$(echo)', '`echo`', 'high\n', 'x'.repeat(201)]) {
      await assert.rejects(host.harness.callRpc('roles_update', { ...roleInput, id: role.id, reasoningLevel }));
      await assert.rejects(host.harness.callRpc('roles_create', { ...roleInput, slug: 'unsafe', reasoningLevel }));
    }
    assert.equal(spawns.length, 4);
  } finally { await host.harness.dispose(); }
});

test('agent file sync preserves legacy and custom reasoning values and rejects unsafe tokens', () => {
  for (const reasoningLevel of ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'ultracode', 'adaptive', null]) {
    const canon = { ...roleInput, description: '', permissionMode: null, color: 'gray' as const, reasoningLevel };
    assert.equal(parseAgentFile(canon.slug, serializeAgentFile(canon, null), 1).canon.reasoningLevel, reasoningLevel);
  }
  const invalid = '---\nname: reviewer\nbb:\n  reasoning: high;echo\n---\nReview.';
  assert.equal(parseAgentFile('test-reviewer', invalid, 1).canon.reasoningLevel, null);
});

// Where role threads run (BBP-45, BBP-48). Machines: mac (the bb server),
// mini and g5. proj_mini has its only checkout on mini; proj_two has checkouts
// on mac and mini; caller threads sit in proj_mini or in proj_other.
const onHost = (hostId: string) => ({ type: 'host', hostId, workspace: { type: 'unmanaged', path: null } });
const MINI_ONLY = onHost('host_mini');
const THREADS: Record<string, { projectId: string; environmentId: string | null }> = {
  'caller-same': { projectId: 'proj_mini', environmentId: 'env_same' },
  'caller-g5': { projectId: 'proj_other', environmentId: 'env_g5' },
  'caller-mini': { projectId: 'proj_other', environmentId: 'env_mini' },
};
const ENV_HOSTS: Record<string, string> = { env_same: 'host_mini', env_g5: 'host_g5', env_mini: 'host_mini' };
const SOURCES: Record<string, Array<{ type: string; hostId: string }>> = {
  proj_mini: [{ type: 'local_path', hostId: 'host_mini' }],
  proj_two: [{ type: 'local_path', hostId: 'host_mac' }, { type: 'local_path', hostId: 'host_mini' }],
};
function placementHost() {
  const spawns: Array<Record<string, any>> = [];
  const host = createFakePluginHost({ pluginId: 'agent-roles', settings: { syncEnabled: false },
    sdk: {
      threads: {
        spawn: (args: any) => { spawns.push(args); return { id: `thread-${spawns.length}` }; },
        get: ({ threadId }: any) => {
          const t = THREADS[threadId];
          if (!t) throw new Error(`no thread ${threadId}`);
          return { id: threadId, status: 'active', ...t };
        },
      },
      environments: { get: ({ environmentId }: any) => ({ id: environmentId, hostId: ENV_HOSTS[environmentId] }) },
      projects: { get: ({ projectId }: any) => ({ id: projectId, sources: SOURCES[projectId] ?? [] }) },
      hosts: { list: () => [{ id: 'host_mac', name: 'mac' }, { id: 'host_mini', name: 'mini' }, { id: 'host_g5', name: 'g5' }, { id: 'host_g5b', name: 'g5' }] },
    } as any,
  });
  return { host, spawns };
}
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail('timed out');
}
/** Cancel team runs and let them settle, so nothing touches the host after dispose. */
async function settleRuns(host: ReturnType<typeof createFakePluginHost>) {
  const { runs }: any = await host.harness.callRpc('runs_list', null);
  for (const r of runs) if (r.status === 'running') await host.harness.callRpc('runs_cancel', { id: r.id });
  await until(async () => ((await host.harness.callRpc('runs_list', null)) as any).runs.every((r: any) => r.status !== 'running'));
}

test('the page\'s Chat now runs the role thread on the project\'s only checkout, not the bb server\'s machine', async () => {
  const { host, spawns } = placementHost();
  try {
    await plugin(host.bb);
    await host.harness.callRpc('role_spawn', { roleSlug: 'reviewer', prompt: 'Review', projectId: 'proj_mini', environmentId: null, parentThreadId: null, hidden: false, taskKey: null });
    assert.deepEqual(spawns.at(-1)!.environment, MINI_ONLY);
  } finally { await host.harness.dispose(); }
});

test('a team run started from the page runs its steps on the project\'s only checkout', async () => {
  const { host, spawns } = placementHost();
  try {
    await plugin(host.bb);
    await host.harness.callRpc('runs_start', { teamSlug: 'feature', task: 'Add a flag', projectId: 'proj_mini' });
    await until(() => spawns.length > 0);
    assert.deepEqual(spawns[0]!.environment, MINI_ONLY);
    await settleRuns(host);
  } finally { await host.harness.dispose(); }
});

test('bb role run keeps the machine it resolves, and takes --machine', async () => {
  const { host, spawns } = placementHost();
  try {
    await plugin(host.bb);
    const fromOtherProject = await host.harness.runCli(['run', 'feature', '--task', 'Add a flag', '--project', 'proj_mini'], { threadId: 'caller-g5' });
    assert.equal(fromOtherProject.exitCode, 0, fromOtherProject.stderr);
    await until(() => spawns.length === 1);
    assert.deepEqual(spawns[0]!.environment, MINI_ONLY);
    const onMachine = await host.harness.runCli(['run', 'feature', '--task', 'Add a flag', '--project', 'proj_two', '--machine', 'mac'], { threadId: 'caller-g5' });
    assert.equal(onMachine.exitCode, 0, onMachine.stderr);
    await until(() => spawns.length === 2);
    assert.deepEqual(spawns[1]!.environment, onHost('host_mac'));
    const bad = await host.harness.runCli(['run', 'feature', '--task', 'Add a flag', '--project', 'proj_two', '--machine', 'nowhere']);
    assert.equal(bad.exitCode, 1);
    assert.match(bad.stderr!, /No machine "nowhere"/);
    const runs: any = await host.harness.callRpc('runs_list', null);
    assert.equal(runs.runs.length, 2, 'a bad machine fails before the run exists');
    await settleRuns(host);
  } finally { await host.harness.dispose(); }
});

test('bb role spawn --thread places the role thread by the one rule', async () => {
  const { host, spawns } = placementHost();
  const spawn = async (ctx: Record<string, string>, ...flags: string[]) => {
    const result = await host.harness.runCli(['spawn', 'reviewer', '--prompt', 'Review', '--thread', ...flags], ctx);
    return result.exitCode === 0 ? spawns.at(-1)!.environment : result.stderr;
  };
  try {
    await plugin(host.bb);
    // The caller's environment carries over within its own project only.
    assert.deepEqual(await spawn({ threadId: 'caller-same' }), { type: 'reuse', environmentId: 'env_same' });
    // Another project: the caller's machine when the project has a checkout there, else its only checkout.
    assert.deepEqual(await spawn({ threadId: 'caller-mini' }, '--project', 'proj_two'), onHost('host_mini'));
    assert.deepEqual(await spawn({ threadId: 'caller-g5' }, '--project', 'proj_mini'), MINI_ONLY);
    assert.deepEqual(await spawn({ threadId: 'caller-g5' }, '--project', 'proj_two'), { type: 'project-default' });
    assert.deepEqual(await spawn({}, '--project', 'proj_unknown'), { type: 'project-default' });
    // Explicit choices win over the caller.
    assert.deepEqual(await spawn({ threadId: 'caller-same' }, '--environment', 'env_x'), { type: 'reuse', environmentId: 'env_x' });
    assert.deepEqual(await spawn({ threadId: 'caller-same' }, '--machine', 'mac'), onHost('host_mac'));
    assert.deepEqual(await spawn({ threadId: 'caller-same' }, '--machine', 'host_g5'), onHost('host_g5'));
    assert.match(await spawn({ threadId: 'caller-same' }, '--machine', 'g5'), /ambiguous/);
    assert.match(await spawn({ threadId: 'caller-same' }, '--machine', 'mac', '--environment', 'env_x'), /not both/);
  } finally { await host.harness.dispose(); }
});

test('opening a role job from the page places its thread by the same rule', async () => {
  const { host, spawns } = placementHost();
  const tasks = memoryTasks();
  try {
    await agentRoles(host.bb, { tasksRunner: tasks.run });
    const job: any = await host.harness.callRpc('role_task_create', { roleSlug: 'reviewer', prompt: 'Review the diff', project: 'AG' });
    const { threadId }: any = await host.harness.callRpc('role_chat', { taskKey: job.key, projectId: 'proj_mini', callerThreadId: 'caller-g5', parentThreadId: null });
    assert.deepEqual(spawns.at(-1)!.environment, MINI_ONLY);
    assert.deepEqual(tasks.attached.get(job.key), [threadId]);
    const listed: any = await host.harness.callRpc('role_tasks_list', null);
    assert.deepEqual(listed.tasks.map((t: any) => [t.key, t.threadIds]), [[job.key, [threadId]]]);
    const cli = await host.harness.runCli(['chat', job.key, '--machine', 'mac'], { threadId: 'caller-same' });
    assert.equal(cli.exitCode, 0, cli.stderr);
    assert.deepEqual(spawns.at(-1)!.environment, onHost('host_mac'));
    await host.harness.emitThreadEvent('thread.idle', { thread: { id: threadId }, lastAssistantText: 'Looks good.' } as any);
    assert.deepEqual(tasks.comments, [{ key: job.key, body: `**Reviewer** (thread ${threadId}):\n\nLooks good.` }]);
  } finally { await host.harness.dispose(); }
});

// A thread's role (BBP-46, BBP-60 + cache-optimal lifecycle). Active role
// updates live via thread_role_set (header badge, Role Picker, job reports)
// while bb.agents.configure stays frozen to the thread's boot-time role so
// mid-thread switches never bust KV prompt caches on cold resume.
function roleHost() {
  const metadata = new Map<string, Record<string, unknown>>();
  const spawns: Array<Record<string, any>> = [];
  const host = createFakePluginHost({ pluginId: 'agent-roles', settings: { syncEnabled: false }, agentSkillIds: ['agent-roles'],
    sdk: { threads: {
      spawn: (args: any) => { spawns.push(args); const id = `thread-${spawns.length}`; metadata.set(id, { ...args.pluginMetadata }); return { id }; },
      getPluginMetadata: ({ threadId }: any) => metadata.get(threadId) ?? {},
      updatePluginMetadata: ({ threadId, set }: any) => {
        const next = { ...metadata.get(threadId), ...set };
        metadata.set(threadId, next);
        return next;
      },
    } } as any,
  });
  const configure = (threadId: string) => host.harness.resolveAgentConfiguration({
    pluginMetadata: metadata.get(threadId) ?? {}, thread: { id: threadId, title: null, parentThreadId: null, sourceThreadId: null },
    project: { id: 'project-test', kind: 'standard', name: 'Test', gitRemoteUrl: null }, environment: { id: 'env', name: null, path: null },
  } as any);
  return { host, spawns, metadata, configure };
}

test('changing or clearing a thread role updates the badge while keeping bb.agents.configure cache-stable', async () => {
  const { host, metadata, configure } = roleHost();
  try {
    await plugin(host.bb);
    const spawned = await host.harness.runCli(['spawn', 'reviewer', '--prompt', 'Review', '--thread', '--project', 'project-test']);
    assert.equal(spawned.exitCode, 0, spawned.stderr);
    const bootInstructions = (await configure('thread-1')).instructions ?? '';
    assert.match(bootInstructions, /# Your role: Reviewer/);
    assert.doesNotMatch(bootInstructions, /::agent-role/);

    // Switch mid-thread to analyst via thread_role_set: badge updates, system prompt stays frozen.
    const switched: any = await host.harness.callRpc('thread_role_set', { threadId: 'thread-1', roleSlug: 'analyst' });
    assert.deepEqual(switched, { ok: true, initialRoleSlug: 'reviewer' });
    assert.equal(((await host.harness.callRpc('thread_role', { threadId: 'thread-1' })) as any)?.roleSlug, 'analyst');
    assert.equal((await configure('thread-1')).instructions, bootInstructions);

    // Clear mid-thread: badge clears, system prompt STILL stays frozen to boot-time role.
    const cleared: any = await host.harness.callRpc('thread_role_set', { threadId: 'thread-1', roleSlug: null });
    assert.deepEqual(cleared, { ok: true, initialRoleSlug: 'reviewer' });
    assert.equal(await host.harness.callRpc('thread_role', { threadId: 'thread-1' }), null);
    assert.equal((await configure('thread-1')).instructions, bootInstructions);

    // Plain thread (no boot role) given a role mid-thread: badge updates, system prompt stays null ("").
    const added: any = await host.harness.callRpc('thread_role_set', { threadId: 'plain-thread', roleSlug: 'analyst' });
    assert.deepEqual(added, { ok: true, initialRoleSlug: '' });
    assert.equal(metadata.get('plain-thread')?.initialRoleSlug, '');
    assert.equal(((await host.harness.callRpc('thread_role', { threadId: 'plain-thread' })) as any)?.roleSlug, 'analyst');
    assert.equal((await configure('plain-thread')).instructions, null);
  } finally { await host.harness.dispose(); }
});

test('taskKey rides turn-1 agent-only input instead of system prompt so same-role threads share cached prefixes', async () => {
  const { host, spawns, configure } = roleHost();
  try {
    await plugin(host.bb);
    const s1 = await host.harness.runCli(['spawn', 'reviewer', '--prompt', 'Check A', '--thread', '--task', 'AG-1', '--project', 'project-test']);
    const s2 = await host.harness.runCli(['spawn', 'reviewer', '--prompt', 'Check B', '--thread', '--task', 'AG-2', '--project', 'project-test']);
    assert.equal(s1.exitCode, 0, s1.stderr);
    assert.equal(s2.exitCode, 0, s2.stderr);

    // System prompts are byte-identical across different taskKeys!
    const instr1 = (await configure('thread-1')).instructions ?? '';
    const instr2 = (await configure('thread-2')).instructions ?? '';
    assert.equal(instr1, instr2);
    assert.doesNotMatch(instr1, /AG-1|AG-2/);

    // Turn 1 carries the task note as an agent-only block alongside the visible prompt.
    assert.equal(spawns[0]!.prompt, undefined);
    assert.equal(spawns[0]!.input.length, 2);
    assert.equal(spawns[0]!.input[0].text, 'Check A');
    assert.equal(spawns[0]!.input[1].visibility, 'agent-only');
    assert.match(spawns[0]!.input[1].text, /You are working on task AG-1/);
  } finally { await host.harness.dispose(); }
});

test('a job report names the role the thread has now', async () => {
  const { host } = roleHost();
  const tasks = memoryTasks();
  try {
    await agentRoles(host.bb, { tasksRunner: tasks.run });
    await tasks.run(['create', '--project', 'AG', '--title', '[Reviewer] Review', '--description', 'Review', '--label', 'role:reviewer']);
    const spawned = await host.harness.runCli(['spawn', 'reviewer', '--prompt', 'Review', '--thread', '--task', 'AG-1', '--project', 'project-test']);
    assert.equal(spawned.exitCode, 0, spawned.stderr);
    await host.harness.callRpc('thread_role_set', { threadId: 'thread-1', roleSlug: 'analyst' });
    await host.harness.emitThreadEvent('thread.idle', { thread: { id: 'thread-1' }, lastAssistantText: 'Planned.' } as any);
    await host.harness.callRpc('thread_role_set', { threadId: 'thread-1', roleSlug: null });
    await host.harness.emitThreadEvent('thread.idle', { thread: { id: 'thread-1' }, lastAssistantText: 'Done.' } as any);
    assert.deepEqual(tasks.comments.map((c) => c.body), ['**Analyst** (thread thread-1):\n\nPlanned.', '**Agent** (thread thread-1):\n\nDone.']);
  } finally { await host.harness.dispose(); }
});

test('large role instructions (up to 20,000 chars) are not truncated under the 32,000-char dynamic budget', async () => {
  const { host, configure } = roleHost();
  try {
    await plugin(host.bb);
    const body = 'x'.repeat(12_000);
    const created = await host.harness.runCli(['create', 'deep-manager', '--name', 'Deep Manager', '--description', 'Long role.', '--instructions', body]);
    assert.equal(created.exitCode, 0, created.stderr);
    assert.doesNotMatch(created.stdout!, /cut off/);
    const spawned = await host.harness.runCli(['spawn', 'deep-manager', '--prompt', 'Go', '--thread', '--project', 'project-test']);
    assert.equal(spawned.exitCode, 0, spawned.stderr);
    const injected = (await configure('thread-1')).instructions ?? '';
    assert.ok(injected.includes(body));
    assert.equal(injected.endsWith('[…truncated]'), false);
  } finally { await host.harness.dispose(); }
});

test('contributeInstructions stays static when roles are created or edited (cache-stable global prefix)', async () => {
  const { host } = roleHost();
  try {
    await plugin(host.bb);
    assert.ok(host.harness.registrations.instructionProvider);
    const before = host.harness.registrations.instructionProvider({ threadId: 't1', projectId: 'p1' });
    await host.harness.callRpc('roles_create', { slug: 'extra-role', name: 'Extra', instructions: 'Do extra things.' });
    const after = host.harness.registrations.instructionProvider({ threadId: 't2', projectId: 'p1' });
    assert.equal(before, after);
    assert.ok(before && before.length > 0);
  } finally { await host.harness.dispose(); }
});

test('composer_prepare plans turn-1 system-prompt metadata and one-shot mid-thread transitions without side effects', async () => {
  const { host, metadata, configure } = roleHost();
  try {
    await plugin(host.bb);
    const newPlan: any = await host.harness.callRpc('composer_prepare', { threadId: null, roleSlug: 'reviewer' });
    assert.equal(newPlan.kind, 'new-thread');
    assert.equal(newPlan.originPluginId, 'agent-roles');
    assert.equal(newPlan.metadata.roleSlug, 'reviewer');
    assert.equal(newPlan.metadata.initialRoleSlug, 'reviewer');
    assert.equal(metadata.size, 0, 'composer_prepare must not write metadata');

    // Feed that turn-1 metadata into bb.agents.configure: role enters system prompt on message 1.
    metadata.set('new-1', newPlan.metadata);
    assert.match((await configure('new-1')).instructions ?? '', /# Your role: Reviewer/);

    // No-role on new thread is a noop.
    assert.deepEqual(await host.harness.callRpc('composer_prepare', { threadId: null, roleSlug: null }), { kind: 'noop' });

    // Unknown role fails closed.
    await assert.rejects(host.harness.callRpc('composer_prepare', { threadId: null, roleSlug: 'missing' }), /No role "missing"/);

    // Mid-thread switch and clear produce one-shot transition context without mutating metadata.
    const sw: any = await host.harness.callRpc('composer_prepare', { threadId: 'new-1', roleSlug: 'analyst' });
    assert.equal(sw.kind, 'transition');
    assert.match(sw.context, /changed your role for this thread to Analyst/);
    assert.match(sw.context, /You are the Analyst/);
    const cleared: any = await host.harness.callRpc('composer_prepare', { threadId: 'new-1', roleSlug: null });
    assert.equal(cleared.kind, 'transition');
    assert.match(cleared.context, /cleared the specialist role/);
    assert.equal(metadata.get('new-1')?.roleSlug, 'reviewer', 'metadata unchanged until thread_role_set commits');
  } finally { await host.harness.dispose(); }
});

test('built-in composer submit bridge routes, matches, and decorates cleanly without turn-1 user duplication', () => {
  assert.deepEqual(route('/api/v1/threads/t1/send', 'https://bb.test', 'POST'), { threadId: 't1' });
  assert.deepEqual(route('/api/v1/threads', 'https://bb.test', 'POST'), { threadId: null });
  for (const url of ['https://evil.test/api/v1/threads', '/api/v1/threads/t1/retry', '/api/v1/plugins/agent-roles/rpc/composer_prepare']) {
    assert.equal(route(url, 'https://bb.test', 'POST'), null);
  }
  assert.equal(route('/api/v1/threads', 'https://bb.test', 'GET'), null);

  const sel = { roleSlug: 'reviewer', threadId: null, projectId: 'p1', text: 'Hello' };
  const body = { projectId: 'p1', origin: 'web', input: [{ type: 'text', text: 'Hello' }] };
  assert.equal(matches(sel, null, body), true);
  for (const patch of [{ projectId: 'p2' }, { origin: 'plugin' }, { parentThreadId: 't1' }, { input: [{ type: 'text', text: 'Other' }] }]) {
    assert.equal(matches(sel, null, { ...body, ...patch }), false);
  }

  const input = [{ type: 'text', text: 'Hello', mentions: [] }, { type: 'localFile', path: '/tmp/a' }];
  const req = { input, projectId: 'p1', model: 'm1', environment: { type: 'reuse', environmentId: 'e1' }, sendAt: 123 };
  const newThread = decorate(req, {
    kind: 'new-thread',
    originPluginId: 'agent-roles',
    metadata: { roleId: 'r1', roleSlug: 'reviewer', roleName: 'Reviewer', roleColor: 'violet', initialRoleSlug: 'reviewer' },
  });
  assert.equal(newThread.origin, 'plugin');
  assert.equal(newThread.originPluginId, 'agent-roles');
  assert.deepEqual(newThread.input, input, 'new-thread leaves turn-1 input untouched');

  const trans = decorate(req, { kind: 'transition', context: 'Switch to Analyst.' });
  assert.equal(trans.originPluginId, undefined);
  assert.equal((trans.input as any[]).length, 3);
  assert.equal((trans.input as any[])[2].visibility, 'agent-only');
  assert.equal((trans.input as any[])[2].text, 'Switch to Analyst.');

  assert.equal(decorate(req, { kind: 'noop' }), req);
});

test('an unsent pick stays armed while parked and is handed back once', () => {
  const target = (roleSlug: string) => ({
    element: () => null,
    read: () => ({ roleSlug, threadId: 't1', projectId: null, text: '' }),
    prepare: async () => ({ kind: 'noop' as const }),
    commit: async () => undefined,
    settle: () => undefined,
  });
  const first = target('developer');
  const second = target('analyst');
  parkRole('t1', { target: first, role: { slug: 'developer' }, committed: null });
  assert.equal(composerTargets.has(first), true);
  parkRole('t1', { target: second, role: { slug: 'analyst' }, committed: null });
  assert.deepEqual([...composerTargets], [second], 'a newer pick replaces the parked one');
  assert.equal(unparkRole('t2'), null);
  assert.equal(unparkRole('t1', first), null, 'a replaced target cannot drop the newer pick');
  assert.deepEqual(unparkRole('t1')?.role, { slug: 'analyst' });
  assert.equal(composerTargets.size, 0);
  assert.equal(unparkRole('t1'), null);
});

test('a role sent while the composer remounts is not sent again', async () => {
  const picker = () => {
    let pending: { roleSlug: string; threadId: string; projectId: null; text: string } | null =
      { roleSlug: 'developer', threadId: 't1', projectId: null, text: '' };
    return {
      element: () => null,
      read: () => pending,
      prepare: async () => ({ kind: 'transition' as const, context: 'ROLE BLOCK' }),
      commit: async () => undefined,
      settle: (sent: { roleSlug: string | null }) => { if (pending?.roleSlug === sent.roleSlug) pending = null; },
    };
  };
  const bodies: string[] = [];
  const collapsed = picker();
  const remounted = picker();
  const saved = { window: globalThis.window, document: globalThis.document, location: globalThis.location };
  const fakeWindow = { fetch: async (input: Request | string, init?: RequestInit) => {
    bodies.push(await new Request(input, init).text());
    if (bodies.length === 1) { unparkRole('t1'); composerTargets.add(remounted); }
    return new Response('{}');
  } };
  Object.assign(globalThis, {
    window: fakeWindow,
    document: { addEventListener: () => undefined, removeEventListener: () => undefined },
    location: { origin: 'http://bb.test' },
  });
  const unmount = mountBridge();
  try {
    parkRole('t1', { target: collapsed, role: null, committed: null });
    const send = () => (fakeWindow.fetch as unknown as typeof fetch)('http://bb.test/api/v1/threads/t1/send', {
      method: 'POST', body: JSON.stringify({ input: [{ type: 'text', text: 'hi' }] }),
    });
    await send();
    await send();
    assert.equal(bodies.filter((body) => body.includes('ROLE BLOCK')).length, 1);
    assert.equal(bodies[0]!.includes('ROLE BLOCK'), true);
    assert.equal(bodies.length, 2);
  } finally {
    unmount();
    composerTargets.clear();
    Object.assign(globalThis, saved);
  }
});
