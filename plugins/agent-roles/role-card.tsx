// The agent-role card: in a thread's header row (`experimental_threadHeaderRow`)
// and in `::agent-role{slug="…"}` message directives. `COLOR_DOT` is here
// because the page's role lists and editors draw the same dots.
import { useState } from "react";
import type { Role } from "./server";
import type { RoleColor } from "./shared";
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
