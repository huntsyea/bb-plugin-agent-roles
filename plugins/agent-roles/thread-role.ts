// A thread's role (fork, BBP-60 + cache-optimal lifecycle): which role a
// thread currently has, which role it booted with, and the briefing it
// receives. Every reader goes through this module: bb.agents.configure (the
// immutable boot-time system prompt), the thread_role RPC (the live header
// badge), the job report on thread.idle and the CLI's warning about cut-off
// instructions.
//
// Separating `initialRoleSlug` (immutable, drives bb.agents.configure) from
// `roleSlug` (current active role, drives UI badge and job reports) guarantees
// that adding, switching, or clearing a role mid-thread never mutates the
// system/developer prompt on a later cold resume — preserving KV prefix caches
// across Claude Code, Codex, Pi and Antigravity Plus.
//
// Role Picker keeps a copy of the metadata and briefing helpers
// (plugins/role-picker/role-metadata.ts; bb builds each plugin from its own
// folder only), and its role-metadata.test.ts fails if the copy drifts.

/** This plugin's thread metadata, as spawnRole seeds it and Role Picker updates it. */
export type RoleMetadata = {
  roleId: string;
  roleSlug: string;
  roleName: string;
  roleColor: string;
  /** Immutable role slug the thread booted with ("" = none). */
  initialRoleSlug?: string;
  taskKey?: string | null;
};

export interface RoleMetadataOptions {
  /** Immutable role slug the thread started with ("" = none). */
  initialRoleSlug?: string;
  /** Tasks record key attached to this thread. */
  taskKey?: string | null;
}

/**
 * The metadata for a thread with `role`, or for a thread whose role was
 * cleared (`null`): every active role key is then the empty string, which
 * outranks whatever role the thread was spawned with.
 */
export function roleMetadata(
  role: { id: string; slug: string; name: string; color: string } | null,
  options?: RoleMetadataOptions,
): RoleMetadata {
  const keys: RoleMetadata = role
    ? { roleId: role.id, roleSlug: role.slug, roleName: role.name, roleColor: role.color }
    : { roleId: "", roleSlug: "", roleName: "", roleColor: "" };
  if (options?.initialRoleSlug !== undefined) keys.initialRoleSlug = options.initialRoleSlug;
  if (options?.taskKey !== undefined) keys.taskKey = options.taskKey;
  return keys;
}

/** The active role slug the metadata states: a slug, "" when cleared, undefined when it says nothing. */
export function metadataRoleSlug(metadata: { readonly [key: string]: unknown }): string | undefined {
  return typeof metadata.roleSlug === "string" ? metadata.roleSlug : undefined;
}

/** The immutable boot-time role slug the metadata states: a slug, "" when booted without a role, undefined for legacy threads. */
export function metadataInitialRoleSlug(metadata: { readonly [key: string]: unknown }): string | undefined {
  return typeof metadata.initialRoleSlug === "string" ? metadata.initialRoleSlug : undefined;
}

/**
 * BB 0.51 caps dynamic configure() instructions at 32,768 characters
 * (PLUGIN_DYNAMIC_INSTRUCTIONS_MAX_CHARS). Keep briefings safely under that.
 */
export const INSTRUCTION_BUDGET = 32_000;

export interface BriefedRole { slug: string; name: string; description: string; instructions: string }

export interface Briefing {
  /** What the thread receives in its system/developer prompt: header + instructions, cut to budget. */
  text: string;
  /** Characters of instructions that fit after the header. */
  room: number;
  truncated: boolean;
}

/**
 * The hidden system/developer instructions a role thread boots with.
 * Pure function of the role only (no per-thread taskKey, no output-polluting
 * UI directive) so every thread of the same role shares an identical prefix.
 */
export function roleBriefing(role: BriefedRole): Briefing {
  const headLines = [`# Your role: ${role.name}`];
  if (role.description) headLines.push(role.description);
  const head = `${headLines.join("\n")}\n\n`;
  const room = INSTRUCTION_BUDGET - head.length;
  const truncated = role.instructions.length > room;
  const body = truncated ? role.instructions.slice(0, room - 20) + "\n[…truncated]" : role.instructions;
  return { text: head + body, room, truncated };
}

/**
 * Per-thread task note passed in turn 1's agent-only user input instead of the
 * system prompt, so concurrent threads of the same role keep identical system
 * prompt prefixes for cross-thread caching.
 */
export function taskContextNote(taskKey: string): string {
  return `You are working on task ${taskKey}. Read it with \`bb tasks show ${taskKey}\`; your final answer is posted there as a comment automatically.`;
}

/**
 * One-shot agent-only transition note injected ONLY on the turn where the user
 * adds, switches, or clears a role mid-thread. Never repeated on subsequent
 * turns and never mutates the system prompt, preserving KV prefix caches.
 */
export function roleTransitionContext(role: { name: string; instructions: string } | null): string {
  return role
    ? `The user changed your role for this thread to ${role.name}. Apply this role starting with this message and for subsequent messages until the user changes it again, overriding any earlier role instructions. Keep the user's chosen provider, model and permissions.\n\n${role.instructions}`
    : "The user cleared the specialist role for this thread. Override any earlier role instructions and continue as the general assistant starting with this message.";
}

export interface ThreadRole<R> {
  /** Current active role (null when none or cleared). Drives badge, Role Picker and job reports. */
  role: R | null;
  /** Immutable boot-time role (null when booted without a role). Drives bb.agents.configure. */
  initialRole: R | null;
  /** Immutable boot-time slug ("" when booted without a role). */
  initialRoleSlug: string;
  taskKey: string | null;
}

export interface ThreadRolesDeps<R> {
  roleBySlug(slug: string): R | null;
  /** The role_threads row for a thread this plugin spawned. */
  spawned(threadId: string): { roleSlug: string; taskKey: string | null } | null;
  /** This plugin's metadata for a thread ({} when none). */
  metadata(threadId: string): Promise<{ readonly [key: string]: unknown }>;
}

/**
 * Resolve a thread's active and boot-time roles.
 *
 * - Active `role`: metadata `roleSlug` wins over `role_threads` so mid-thread
 *   Role Picker switches and clears (`""`) take effect immediately in the UI
 *   and job reports.
 * - Boot-time `initialRole`: explicit `initialRoleSlug` wins (including `""`
 *   for a thread that booted without a role), then legacy `role_threads`
 *   spawn record, then legacy `roleSlug`. This keeps `bb.agents.configure`
 *   byte-identical across warm turns and cold resumes.
 */
export function makeThreadRoles<R>(deps: ThreadRolesDeps<R>) {
  function resolve(threadId: string, metadata: { readonly [key: string]: unknown }): ThreadRole<R> {
    const row = deps.spawned(threadId);
    const activeSlug = metadataRoleSlug(metadata) ?? row?.roleSlug ?? "";
    const initialSlug = metadataInitialRoleSlug(metadata) ?? row?.roleSlug ?? metadataRoleSlug(metadata) ?? "";
    const taskKey = typeof metadata.taskKey === "string" ? metadata.taskKey || null : row?.taskKey ?? null;
    return {
      role: activeSlug ? deps.roleBySlug(activeSlug) : null,
      initialRole: initialSlug ? deps.roleBySlug(initialSlug) : null,
      initialRoleSlug: initialSlug,
      taskKey,
    };
  }
  return {
    /** With the thread's metadata in hand (bb.agents.configure). */
    resolve,
    /** Fetching the metadata; a thread whose metadata can't be read falls back to how it was spawned. */
    async lookup(threadId: string): Promise<ThreadRole<R>> {
      let metadata: { readonly [key: string]: unknown } = {};
      try { metadata = await deps.metadata(threadId); } catch { /* not readable: use the spawn record */ }
      return resolve(threadId, metadata);
    },
  };
}
