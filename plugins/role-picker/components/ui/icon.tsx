// Thin wrapper over the host's icon renderer. bb draws its own glyphs — and any
// icon another plugin registered — so this plugin bundles no icon set: the old
// vendored renderer (icon-extended.tsx, icon-registry.ts) and the ~100 MB
// hugeicons packages it imported are gone. See frontend-hooks-and-ui.md.
import type { CSSProperties } from "react";
// The import alias only capitalizes it for JSX; the SDK name is unchanged.
import { experimental_Icon as HostIcon } from "@get-bb/plugin-sdk/app";

export interface IconProps {
  name: string;
  /** Drawn when the host has no icon called `name`; defaults to the host's Zap. */
  fallback?: string;
  className?: string;
  style?: CSSProperties;
  "aria-hidden"?: boolean | "true" | "false";
  "aria-label"?: string;
}

/** The icon name the host resolves; every name this plugin draws is bb's own. */
export type IconName = string;

export function Icon({ name, fallback = "Zap", ...props }: IconProps) {
  return <HostIcon name={name} fallback={fallback} {...props} />;
}
