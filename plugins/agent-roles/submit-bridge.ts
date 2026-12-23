// BB has no composer submit middleware. This scoped, full-trust content script
// decorates ONLY:
//   1. New-thread creation (POST /api/v1/threads) when a role is selected,
//      attaching originPluginId + pluginMetadata so bb.agents.configure injects
//      the role into the system/developer prompt on turn 1 (zero user-turn copy).
//   2. Existing-thread sends (POST /api/v1/threads/:id/send) ONLY on the one
//      turn where the user added, switched, or cleared a role, appending a
//      single one-shot agent-only transition block and committing metadata via
//      thread_role_set once the send succeeds. Unchanged turns pass straight
//      through untouched.
import type { ComposerPlan } from "./server";

export type ComposerSelection = {
  roleSlug: string | null;
  threadId: string | null;
  projectId: string | null;
  text: string;
};

export type ComposerTarget = {
  element: () => HTMLElement | null;
  read: () => ComposerSelection | null;
  prepare: (selection: ComposerSelection) => Promise<ComposerPlan>;
  commit: (selection: ComposerSelection) => Promise<void>;
  /** A send applied this role change: stop treating the same pick as pending. */
  settle: (selection: ComposerSelection) => void;
};

export const composerTargets = new Set<ComposerTarget>();

// On phones bb collapses a thread's composer whenever the keyboard closes, which
// unmounts the role picker. A role that was picked but not sent yet is parked
// here: its target stays armed, so a send from the collapsed composer still
// applies it, and the next picker to mount for the thread takes it back.
export type ParkedRole<R> = { target: ComposerTarget; role: R | null; committed: string | null };
const parkedRoles = new Map<string, ParkedRole<unknown>>();

export function parkRole<R>(threadId: string, parked: ParkedRole<R>): void {
  unparkRole(threadId);
  composerTargets.add(parked.target);
  parkedRoles.set(threadId, parked);
}

/** Take the parked pick back; with `target`, only if that target parked it. */
export function unparkRole<R>(threadId: string, target?: ComposerTarget): ParkedRole<R> | null {
  const parked = parkedRoles.get(threadId) as ParkedRole<R> | undefined;
  if (!parked || (target && parked.target !== target)) return null;
  parkedRoles.delete(threadId);
  composerTargets.delete(parked.target);
  return parked;
}

export function route(url: string, origin: string, method: string): { threadId: string | null } | null {
  const parsed = new URL(url, origin);
  if (parsed.origin !== origin || method !== "POST") return null;
  if (parsed.pathname === "/api/v1/threads") return { threadId: null };
  const match = /^\/api\/v1\/threads\/([^/]+)\/send$/.exec(parsed.pathname);
  return match ? { threadId: decodeURIComponent(match[1]!) } : null;
}

export function matches(selection: ComposerSelection, threadId: string | null, body: Record<string, unknown>): boolean {
  if (selection.threadId !== threadId || !Array.isArray(body.input)) return false;
  if (threadId) return true;
  if (body.origin === "plugin" || body.parentThreadId || body.sourceThreadId || body.originKind) return false;
  return (
    selection.projectId === body.projectId &&
    body.input
      .filter((b: { type?: string; visibility?: string }) => b.type === "text" && b.visibility !== "agent-only")
      .map((b: { text?: string }) => b.text ?? "")
      .join("")
      .trim() === selection.text.trim()
  );
}

export function decorate(body: Record<string, unknown>, plan: ComposerPlan): Record<string, unknown> {
  if (plan.kind === "noop") return body;
  if (plan.kind === "new-thread") {
    return {
      ...body,
      origin: "plugin",
      originPluginId: plan.originPluginId,
      pluginMetadata: plan.metadata,
    };
  }
  return {
    ...body,
    input: [...(body.input as unknown[]), { type: "text", text: plan.context, mentions: [], visibility: "agent-only" }],
  };
}

export function mountBridge() {
  const previous = window.fetch;
  let alive = true;
  let active: { target: ComposerTarget; selection: ComposerSelection | null } | null = null;

  const capture = (event: Event) => {
    if (!(event.target instanceof Node)) return;
    for (const target of composerTargets) {
      const form = target.element()?.closest("form");
      if (form?.contains(event.target)) {
        active = { target, selection: target.read() };
        return;
      }
    }
    active = null;
  };
  for (const event of ["pointerdown", "focusin", "keydown", "submit"]) {
    document.addEventListener(event, capture, true);
  }

  const wrapped: typeof fetch = async (input, init) => {
    if (!alive) return previous.call(window, input, init);
    const url = input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const destination = route(url, location.origin, method);
    if (!destination) return previous.call(window, input, init);

    const actual = input instanceof Request ? new Request(input, init) : new Request(new URL(url, location.origin), init);
    const body = (await actual.clone().json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return previous.call(window, input, init);

    const candidates = [...composerTargets]
      .map((target) => ({ target, selection: target.read() }))
      .filter((item): item is { target: ComposerTarget; selection: ComposerSelection } =>
        Boolean(item.selection && matches(item.selection, destination.threadId, body)),
      );

    // An explicitly focused composer with no pending role change must never
    // borrow a selection from another split pane with an identical draft.
    const chosen =
      active && composerTargets.has(active.target)
        ? active.selection && matches(active.selection, destination.threadId, body)
          ? { target: active.target, selection: active.selection }
          : undefined
        : candidates.length === 1
          ? candidates[0]
          : undefined;
    if (!chosen) return previous.call(window, input, init);

    const plan = await chosen.target.prepare(chosen.selection);
    actual.signal.throwIfAborted();
    if (plan.kind === "noop") return previous.call(window, input, init);

    const headers = new Headers(actual.headers);
    headers.set("content-type", "application/json");
    const response = await previous.call(
      window,
      new Request(actual, { headers, body: JSON.stringify(decorate(body, plan)) }),
    );
    if (response.ok) {
      active = null;
      if (plan.kind === "transition") {
        // Synchronous, and for every picker: the composer may have remounted
        // while this send was in flight, and must not send the role twice.
        for (const target of [...composerTargets, chosen.target]) target.settle(chosen.selection);
        await chosen.target.commit(chosen.selection).catch(() => undefined);
      }
    }
    return response;
  };

  window.fetch = wrapped;
  return () => {
    alive = false;
    for (const event of ["pointerdown", "focusin", "keydown", "submit"]) {
      document.removeEventListener(event, capture, true);
    }
    if (window.fetch === wrapped) window.fetch = previous;
  };
}
