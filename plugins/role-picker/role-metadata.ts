// Fork (BBP-60 + cache-optimal lifecycle): Agent Roles' thread metadata and
// briefing helpers, as Role Picker writes and reads them.
// Agent Roles owns the format (plugins/agent-roles/thread-role.ts). bb's server
// builds each plugin from its own folder only, so this is a copy;
// role-metadata.test.ts fails if the two drift apart.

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

/** The metadata for a thread with `role`, or for a cleared role (`null`): every active role key is then "". */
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

/** BB 0.51 caps dynamic configure() instructions at 32,768 characters. */
export const INSTRUCTION_BUDGET = 32_000;

export interface BriefedRole { slug: string; name: string; description: string; instructions: string }

export interface Briefing {
  text: string;
  room: number;
  truncated: boolean;
}

/** Hidden system/developer instructions for standalone local-preset threads on turn 1. */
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
 * One-shot agent-only transition note injected ONLY on the turn where the user
 * adds, switches, or clears a role mid-thread. Never repeated on subsequent
 * turns and never mutates the system prompt, preserving KV prefix caches.
 */
export function roleTransitionContext(role: { name: string; instructions: string } | null): string {
  return role
    ? `The user changed your role for this thread to ${role.name}. Apply this role starting with this message and for subsequent messages until the user changes it again, overriding any earlier role instructions. Keep the user's chosen provider, model and permissions.\n\n${role.instructions}`
    : "The user cleared the specialist role for this thread. Override any earlier role instructions and continue as the general assistant starting with this message.";
}
