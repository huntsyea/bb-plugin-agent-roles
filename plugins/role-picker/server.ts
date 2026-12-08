import { defineRpcContract, type BbPluginApi } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import { presets } from './presets.ts';
// Fork (BBP-60 + cache-optimal lifecycle): Agent Roles' thread metadata and
// briefing helpers, copied in role-metadata.ts.
import {
  metadataInitialRoleSlug,
  metadataRoleSlug,
  roleBriefing,
  roleMetadata,
  roleTransitionContext,
} from './role-metadata.ts';

const role = z.object({ id: z.string(), slug: z.string(), name: z.string(), description: z.string(), instructions: z.string(), color: z.string() });
const rolesOutput = z.object({ roles: z.array(role) });
const metadata = z.object({
  roleId: z.string(),
  roleSlug: z.string(),
  roleName: z.string(),
  roleColor: z.string(),
  initialRoleSlug: z.string().optional(),
});
const preparedOutput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('noop') }),
  z.object({ kind: z.literal('new-thread'), originPluginId: z.enum(['agent-roles', 'role-picker']), metadata }),
  z.object({ kind: z.literal('transition'), context: z.string() }),
]);
const threadRoleSetOutput = z.object({ ok: z.literal(true), initialRoleSlug: z.string() });
export type Role = z.infer<typeof role>;
export type PreparedPlan = z.infer<typeof preparedOutput>;

export const rpcContract = defineRpcContract({
  roles: { input: z.null(), output: rolesOutput },
  current: { input: z.object({ threadId: z.string().min(1) }), output: z.object({ roleSlug: z.string().nullable() }) },
  prepare: {
    input: z.object({ roleSlug: z.string().min(1).max(100).nullable(), threadId: z.string().min(1).nullable() }).strict(),
    output: preparedOutput,
  },
  commit: {
    input: z.object({ roleSlug: z.string().min(1).max(100).nullable(), threadId: z.string().min(1) }).strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
});

export default function (bb: BbPluginApi) {
  const companionAvailable = async () => (await bb.sdk.plugins.list()).plugins.some(p => p.id === 'agent-roles' && p.enabled && p.status === 'running');
  const shared = () => bb.sdk.plugins.callRpc({ pluginId: 'agent-roles', method: 'roles_list', input: null, outputSchema: rolesOutput });

  const list = async () => {
    let imported: Role[] = [];
    try { if (await companionAvailable()) imported = (await shared()).roles.map(r => ({ ...r, slug: 'shared:' + r.slug })); } catch { bb.log.warn('Agent Roles is unavailable; local presets remain usable.'); }
    // Fork: Agent Roles is the single source of roles. Local presets are listed only as a fallback; prepare still resolves them for threads that already use one.
    return { roles: imported.length ? imported : presets };
  };

  async function resolveSelection(roleSlug: string | null): Promise<{ selected: Role | null; sharedSlug: string | null; available: boolean }> {
    const local = presets.find(r => r.slug === roleSlug) ?? null;
    const available = await companionAvailable();
    const sharedSlug = roleSlug?.startsWith('shared:') ? roleSlug.slice(7) : null;
    const selected = local ?? (sharedSlug && available ? (await shared()).roles.find(r => r.slug === sharedSlug) ?? null : null);
    if (roleSlug && !selected) throw new Error('This role is unavailable. Enable its source or choose a built-in role.');
    return { selected, sharedSlug, available };
  }

  // Standalone local-preset threads receive their turn-1 role in the system/developer
  // prompt, frozen to `initialRoleSlug` so mid-thread switches never bust KV caches.
  // Shared Agent Roles threads use `originPluginId: "agent-roles"`, so Agent Roles
  // owns their system prompt and this handler stays silent for them.
  bb.agents.configure((ctx) => {
    const initialSlug = metadataInitialRoleSlug(ctx.pluginMetadata) ?? metadataRoleSlug(ctx.pluginMetadata) ?? '';
    const local = presets.find(r => r.slug === initialSlug);
    if (!local) return { tools: [], skills: [] };
    return { tools: [], skills: [], instructions: roleBriefing(local).text };
  });

  bb.rpc.register(rpcContract, {
    roles: list,
    current: async ({ threadId }) => {
      const own = metadataRoleSlug(await bb.sdk.threads.getPluginMetadata({ threadId, pluginId: bb.pluginId }));
      if (own !== undefined) return { roleSlug: own || null };
      if (!await companionAvailable()) return { roleSlug: null };
      const sharedMeta = metadataRoleSlug(await bb.sdk.threads.getPluginMetadata({ threadId, pluginId: 'agent-roles' }));
      if (sharedMeta !== undefined) return { roleSlug: sharedMeta ? `shared:${sharedMeta}` : null };
      const legacy = await bb.sdk.plugins.callRpc({ pluginId: 'agent-roles', method: 'thread_role', input: { threadId }, outputSchema: z.object({ roleSlug: z.string() }).nullable() });
      return { roleSlug: legacy ? `shared:${legacy.roleSlug}` : null };
    },
    prepare: async ({ roleSlug, threadId }) => {
      const { selected, sharedSlug } = await resolveSelection(roleSlug);
      // Turn 1 (new thread): pass pluginMetadata directly on POST /api/v1/threads so
      // bb.agents.configure injects the role into the system/developer prompt once,
      // with zero user-message duplication.
      if (!threadId) {
        if (!selected || !roleSlug) return { kind: 'noop' as const };
        if (sharedSlug) {
          return {
            kind: 'new-thread' as const,
            originPluginId: 'agent-roles' as const,
            metadata: roleMetadata({ ...selected, slug: sharedSlug }, { initialRoleSlug: sharedSlug }),
          };
        }
        return {
          kind: 'new-thread' as const,
          originPluginId: 'role-picker' as const,
          metadata: roleMetadata({ ...selected, slug: roleSlug }, { initialRoleSlug: roleSlug }),
        };
      }
      // Mid-thread switch/add/clear: emit a single one-shot agent-only transition block.
      // Metadata is committed only after the send succeeds (see `commit`).
      return { kind: 'transition' as const, context: roleTransitionContext(selected) };
    },
    commit: async ({ roleSlug, threadId }) => {
      const { selected, sharedSlug, available } = await resolveSelection(roleSlug);
      let ownExisting: { readonly [key: string]: unknown } = {};
      try { ownExisting = await bb.sdk.threads.getPluginMetadata({ threadId, pluginId: bb.pluginId }); } catch { /* absent or unreadable */ }
      const ownInitial = metadataInitialRoleSlug(ownExisting) ?? metadataRoleSlug(ownExisting) ?? '';
      if (available) {
        await bb.sdk.plugins.callRpc({
          pluginId: 'agent-roles',
          method: 'thread_role_set',
          input: { threadId, roleSlug: selected && sharedSlug ? sharedSlug : null },
          outputSchema: threadRoleSetOutput,
        });
      }
      await bb.sdk.threads.updatePluginMetadata({
        threadId,
        pluginId: bb.pluginId,
        set: roleMetadata(selected && roleSlug ? { ...selected, slug: roleSlug } : null, { initialRoleSlug: ownInitial }),
      });
      return { ok: true as const };
    },
  });
}
