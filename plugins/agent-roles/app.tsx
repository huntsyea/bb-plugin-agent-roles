// bb-plugin-agent-roles — frontend entry.
//
// Registers what bb shows on its own surfaces, the composer role picker, and the nav panel:
//   ::agent-role{slug="…"} message directives      → RoleDirective
//   the open thread's agent role, under its header → ThreadRoleRow
//   composer action (New thread & open threads)    → ComposerRolePicker + mountBridge
//   /plugins/agent-roles/roles                     → the page (roles, teams, runs)
//
// The page is the plugin's heaviest code, so it is deferred with
// `experimental_lazy`: bb fetches and evaluates it once startup settles, not in
// the entry. The entry keeps only the lightweight thread and composer surfaces.
import { useCallback, useEffect, useState } from "react";
import {
  definePluginApp,
  experimental_lazy,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import type { Role, rpcContract } from "./server";
import { ComposerRolePicker } from "./composer-role-picker";
import { RoleCard } from "./role-card";
import { ROLES_CHANGED, THREAD_ROLES_CHANGED } from "./shared";
import { mountBridge } from "./submit-bridge";

const PANEL_PATH = "roles";

const AgentRolesPage = experimental_lazy(() =>
  import("./page").then((module) => ({ default: module.AgentRolesPage })),
);

function RoleDirective({ attributes }: { attributes: Readonly<Record<string, string>> }) {
  const rpc = useRpc<typeof rpcContract>();
  const [role, setRole] = useState<Role | null | undefined>(undefined);
  const slug = attributes.slug ?? "";
  useEffect(() => {
    rpc.call("roles_list").then((r) => setRole(r.roles.find((x) => x.slug === slug) ?? null)).catch(() => setRole(null));
  }, [rpc, slug]);
  if (role === undefined) return <span className="text-xs text-muted-foreground">…</span>;
  if (role === null) return <span className="text-xs text-muted-foreground">agent role “{slug}”</span>;
  return <RoleCard role={role} taskKey={attributes.task ?? null} />;
}

/** The thread's agent role, under its header (SDK: `experimental_threadHeaderRow`). */
function ThreadRoleRow({ threadId }: ExperimentalThreadHeaderRowProps) {
  const rpc = useRpc<typeof rpcContract>();
  const [info, setInfo] = useState<Awaited<ReturnType<typeof rpc.call<"thread_role">>> | undefined>(undefined);
  const refresh = useCallback(() => {
    rpc.call("thread_role", { threadId }).then(setInfo).catch(() => setInfo(null));
  }, [rpc, threadId]);
  useEffect(() => { refresh(); }, [refresh]);
  useRealtime(THREAD_ROLES_CHANGED, (payload) => {
    const changedId = (payload as { threadId?: string } | null)?.threadId;
    if (!changedId || changedId === threadId) refresh();
  });
  useRealtime(ROLES_CHANGED, refresh);
  if (!info) return null;
  // Hidden on narrow screens: the composer picker shows the role color there instead.
  return <div className="px-4 pt-2 max-md:hidden"><RoleCard role={{ name: info.roleName, slug: info.roleSlug, description: info.description, color: info.color, instructions: info.instructions }} taskKey={info.taskKey} /></div>;
}

export default definePluginApp((app) => {
  app.contentScripts.register({ id: "composer-role-submit", mount: mountBridge });
  app.composer.customize({
    id: "agent-role-picker",
    scopes: ["thread", "new-thread"],
    actions: [{ id: "choose-role", component: ComposerRolePicker }],
  });
  app.slots.messageDirective({ id: "agent-role", component: RoleDirective });
  app.slots.experimental_threadHeaderRow({ id: "role-badge", component: ThreadRoleRow });
  app.slots.navPanel({
    id: "roles",
    title: "Agent roles",
    icon: "UserRound",
    path: PANEL_PATH,
    component: AgentRolesPage,
  });
});
