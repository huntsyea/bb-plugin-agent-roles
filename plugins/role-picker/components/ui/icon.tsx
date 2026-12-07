// Thin wrapper over the host's icon renderer. bb draws its own glyphs — and any
// icon another plugin registered — so this plugin bundles no icon set: the old
// vendored renderer (icon-extended.tsx, icon-registry.ts) and the ~100 MB
// hugeicons packages it imported are gone. See frontend-hooks-and-ui.md.
import { createElement, type CSSProperties } from "react";
import { experimental_Icon } from "@get-bb/plugin-sdk/app";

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
  // createElement keeps the SDK's experimental_ name visible; JSX would need a capitalized alias.
  return createElement(experimental_Icon, { name, fallback, ...props });
}
