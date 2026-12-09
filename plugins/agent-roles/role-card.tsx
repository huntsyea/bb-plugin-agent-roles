// The agent-role card for `::agent-role{slug="…"}` message directives, and the
// slim role line in a thread's header row (`experimental_threadHeaderRow`).
// `COLOR_DOT` is here because the page's role lists and editors draw the same dots.
import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import type { Role } from "./server";
import type { RoleColor } from "./shared";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";

export const COLOR_DOT: Record<RoleColor, string> = {
  gray: "bg-muted-foreground/60",
  red: "bg-red-500",
  orange: "bg-orange-500",
  amber: "bg-amber-500",
  green: "bg-emerald-500",
  teal: "bg-teal-500",
  blue: "bg-blue-500",
  violet: "bg-violet-500",
  pink: "bg-pink-500",
};

/** Text colors matching `COLOR_DOT`, for the composer icon tint on narrow screens. */
export const COLOR_TEXT: Record<RoleColor, string> = {
  gray: "text-muted-foreground",
  red: "text-red-500",
  orange: "text-orange-500",
  amber: "text-amber-500",
  green: "text-emerald-500",
  teal: "text-teal-500",
  blue: "text-blue-500",
  violet: "text-violet-500",
  pink: "text-pink-500",
};

/** The role card shown in thread headers and via `::agent-role{slug="…"}` in messages. */
export function RoleCard({ role, taskKey, compact }: { role: Pick<Role, "name" | "slug" | "description" | "color"> & { instructions?: string }; taskKey?: string | null; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={cn("inline-flex max-w-full flex-col rounded-lg border border-border/70 bg-muted/30", compact ? "px-2 py-1" : "px-3 py-2")}>
      <button type="button" className="flex items-center gap-2 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`Agent role ${role.name}`}>
        <span className={cn("size-2.5 shrink-0 rounded-full", COLOR_DOT[role.color])} />
        <span className={cn("font-medium", compact ? "text-xs" : "text-sm")}>{role.name}</span>
        <code className="text-[11px] text-muted-foreground/70">{role.slug}</code>
        {taskKey ? <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{taskKey}</span> : null}
      </button>
      {open ? (
        <div className="mt-2 max-w-[560px] text-xs leading-relaxed text-muted-foreground">
          {role.description ? <p>{role.description}</p> : null}
          {role.instructions ? <pre className="mt-2 whitespace-pre-wrap font-sans text-[11px]">{role.instructions}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The open thread's role, as a slim right-aligned line under the header that
 * matches the bots-sidebar "Bot" row. Details open in a popover.
 */
export function RoleHeaderLine({ role, taskKey }: { role: Pick<Role, "name" | "description" | "color"> & { instructions?: string }; taskKey?: string | null }) {
  const portalScopeProps = usePortalScopeProps();
  const hasDetails = Boolean(role.description || role.instructions);
  const label = (
    <>
      <span className={cn("size-1.5 shrink-0 rounded-full", COLOR_DOT[role.color])} />
      <span className="truncate">{role.name}</span>
      {taskKey ? <span className="shrink-0 tabular-nums opacity-70">{taskKey}</span> : null}
    </>
  );
  const chip = "flex h-6 max-w-[14rem] items-center gap-1.5 rounded-md px-1 text-[11px] text-muted-foreground";
  return (
    <div className="flex items-center justify-end gap-1.5 px-2 pb-0.5 text-[10px] text-muted-foreground">
      <span>Role</span>
      {hasDetails ? (
        <Popover.Root>
          <Popover.Trigger asChild>
            <button type="button" className={cn(chip, "hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring")} aria-label={`Agent role ${role.name}. Show details`}>{label}</button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content {...portalScopeProps} side="bottom" align="end" sideOffset={4} className="z-[100] max-h-[min(420px,60vh)] w-[min(360px,calc(100vw-24px))] overflow-y-auto rounded-xl border border-border bg-popover p-3 text-xs leading-relaxed text-popover-foreground shadow-lg outline-none">
              <div className="flex items-center gap-2 font-medium"><span className={cn("size-2 rounded-full", COLOR_DOT[role.color])} />{role.name}</div>
              {role.description ? <p className="mt-1.5 text-muted-foreground">{role.description}</p> : null}
              {role.instructions ? <pre className="mt-2 whitespace-pre-wrap font-sans text-[11px] text-muted-foreground">{role.instructions}</pre> : null}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ) : (
        <span className={chip} aria-label={`Agent role ${role.name}`}>{label}</span>
      )}
    </div>
  );
}
