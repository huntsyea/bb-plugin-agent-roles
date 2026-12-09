// Composer action for choosing a specialist role on turn 1 (New thread) or
// adding/switching/clearing a role mid-thread. Unchanged follow-up turns leave
// the submit bridge unarmed so native sends pass through with zero overhead.
import { useCallback, useEffect, useRef, useState } from "react";
import { useComposer, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import * as Popover from "@radix-ui/react-popover";
import type { Role, rpcContract } from "./server";
import { ROLES_CHANGED, THREAD_ROLES_CHANGED } from "./shared";
import { COLOR_DOT, COLOR_TEXT } from "./role-card";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";
import { composerTargets, type ComposerSelection, type ComposerTarget } from "./submit-bridge";

function CompassIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z" />
    </svg>
  );
}

export function ComposerRolePicker() {
  const composer = useComposer();
  const rpc = useRpc<typeof rpcContract>();
  const portalScopeProps = usePortalScopeProps();
  const [open, setOpen] = useState(false);
  const [roles, setRoles] = useState<Role[]>([]);
  const [selected, setSelected] = useState<Role | null>(null);
  const [committed, setCommitted] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const touched = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const snapshot = useRef<ComposerSelection | null>(null);

  const scope = composer.scope;
  const threadId = scope.kind === "thread" ? scope.threadId : null;
  const selectedSlug = selected?.slug ?? null;

  const hasPendingChange =
    scope.kind === "new-thread"
      ? selectedSlug !== null
      : loaded && selectedSlug !== committed;

  snapshot.current = hasPendingChange
    ? {
        roleSlug: selectedSlug,
        threadId,
        projectId: scope.kind === "new-thread" ? scope.projectId : null,
        text: composer.text,
      }
    : null;

  useEffect(() => {
    const target: ComposerTarget = {
      element: () => root.current,
      read: () => snapshot.current,
      prepare: (selection) => rpc.call("composer_prepare", { roleSlug: selection.roleSlug, threadId: selection.threadId }),
      commit: async (selection) => {
        if (!selection.threadId) return;
        // Clear snapshot synchronously so a rapid back-to-back send never
        // duplicates the one-shot transition block before React re-renders.
        snapshot.current = null;
        touched.current = false;
        setCommitted(selection.roleSlug);
        await rpc.call("thread_role_set", { roleSlug: selection.roleSlug, threadId: selection.threadId });
      },
    };
    composerTargets.add(target);
    return () => { composerTargets.delete(target); };
  }, [rpc]);

  const loadThreadState = useCallback(async (id: string, isCancelled: () => boolean) => {
    try {
      const [current, list] = await Promise.all([
        rpc.call("thread_role", { threadId: id }),
        rpc.call("roles_list", null),
      ]);
      if (isCancelled()) return;
      const activeSlug = current?.roleSlug ?? null;
      setRoles(list.roles);
      setCommitted(activeSlug);
      setLoaded(true);
      if (!touched.current) {
        setSelected(activeSlug ? list.roles.find((r) => r.slug === activeSlug) ?? null : null);
      }
    } catch {
      if (!isCancelled()) {
        setLoaded(true);
        setError("Could not read the thread role.");
      }
    }
  }, [rpc]);

  const scopeKey = JSON.stringify(composer.scope);
  useEffect(() => {
    let cancelled = false;
    touched.current = false;
    setSelected(null);
    setCommitted(null);
    setLoaded(threadId === null);
    setOpen(false);
    setError("");
    if (threadId !== null) {
      void loadThreadState(threadId, () => cancelled);
    }
    return () => { cancelled = true; };
  }, [scopeKey, threadId, loadThreadState]);

  useRealtime(THREAD_ROLES_CHANGED, (payload) => {
    if (!threadId) return;
    const changedId = (payload as { threadId?: string } | null)?.threadId;
    if (!changedId || changedId === threadId) {
      void loadThreadState(threadId, () => false);
    }
  });

  useRealtime(ROLES_CHANGED, () => {
    void rpc.call("roles_list", null).then((res) => {
      setRoles(res.roles);
      setSelected((prev) => (prev ? res.roles.find((r) => r.slug === prev.slug) ?? null : null));
    }).catch(() => undefined);
  });

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError("");
    rpc.call("roles_list", null)
      .then((res) => {
        if (!alive) return;
        setRoles(res.roles);
        setSelected((prev) => (prev ? res.roles.find((r) => r.slug === prev.slug) ?? prev : null));
      })
      .catch(() => { if (alive) setError("Could not load roles."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, rpc]);

  return (
    <div className="inline-flex items-center" ref={root}>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <Button
            type="button"
            variant="ghost"
            size={selected ? "sm" : "icon"}
            aria-label={selected ? `Agent role: ${selected.name}` : "Choose an agent role"}
            data-selected={Boolean(selected)}
            className={cn(
              "rounded-md",
              selected
                ? "h-8 max-w-[156px] gap-1.5 px-2 text-xs font-normal max-md:w-8 max-md:p-0 max-md:pointer-coarse:size-10"
                : "size-8 p-0 max-md:pointer-coarse:size-10",
            )}
          >
            {selected ? (
              <>
                {/* Wide screens: dot + name. Narrow screens: the compass tinted in the role color. */}
                <span className={cn("size-2 shrink-0 rounded-full max-md:hidden", COLOR_DOT[selected.color])} />
                <span className="truncate max-md:hidden">{selected.name}</span>
                <span className={cn("hidden max-md:inline-flex", COLOR_TEXT[selected.color])}><CompassIcon /></span>
              </>
            ) : (
              <CompassIcon />
            )}
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            {...portalScopeProps}
            side="top"
            align="end"
            sideOffset={8}
            className="z-[100] w-[min(232px,calc(100vw-24px))] rounded-2xl border border-border bg-popover p-1.5 text-[13px] text-popover-foreground shadow-lg outline-none"
            aria-label="Choose an agent role"
          >
            <div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">Agent role</div>
            {loading ? (
              <p role="status" className="px-2.5 py-2 text-xs text-muted-foreground">Loading…</p>
            ) : error ? (
              <p role="alert" className="px-2.5 py-2 text-xs text-destructive">{error}</p>
            ) : (
              <div className="grid max-h-[min(420px,60vh)] gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <button
                  type="button"
                  aria-pressed={!selected}
                  onClick={() => { touched.current = true; setSelected(null); setOpen(false); }}
                  className="flex min-h-8 cursor-pointer items-center justify-between gap-3 rounded-[10px] px-2.5 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                >
                  <span className="truncate">No role</span>
                  {!selected ? <Icon name="Check" className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                </button>
                {roles.map((role) => (
                  <button
                    type="button"
                    key={role.slug}
                    title={role.description}
                    aria-pressed={selected?.slug === role.slug}
                    onClick={() => { touched.current = true; setSelected(role); setOpen(false); }}
                    className="flex min-h-8 cursor-pointer items-center justify-between gap-3 rounded-[10px] px-2.5 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className={cn("size-2 shrink-0 rounded-full", COLOR_DOT[role.color])} />
                      <span className="truncate">{role.name}</span>
                    </span>
                    {selected?.slug === role.slug ? <Icon name="Check" className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                  </button>
                ))}
                {roles.length === 0 ? (
                  <p className="px-2.5 py-2 text-xs text-muted-foreground">No roles yet. Create one on the Agent roles page.</p>
                ) : null}
              </div>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
