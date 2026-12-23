# Fork notes

Local fork of [dmitriikapustin/bb-plugins-by-kapustin](https://github.com/dmitriikapustin/bb-plugins-by-kapustin), a monorepo of BB plugins.
`main` is our branch, pushed to `origin` ([huntsyea/bb-plugin-agent-roles](https://github.com/huntsyea/bb-plugin-agent-roles), a GitHub fork of upstream). The local folder and our fork are named for agent-roles, the only plugin we run from here.
The `upstream` remote is fetch-only (push is disabled).

- **Base:** upstream `main` at `agent-roles/v0.1.0`
- **Local checkout:** `/Users/huntsyea/Dev/bb-plugins/bb-plugin-agent-roles` (formerly named `kapustin`).
- **Installed in BB from this fork:** `plugins/agent-roles` (2026-10-20; composer role picker folded directly into `agent-roles` on 2026-12-08 so `role-picker` is no longer needed as a separate installed plugin). `plugins/role-picker` stays in the repo to keep the monorepo catalog valid.
- **Other installed plugins from upstream Git:** goals and visual-workflows. **my-tasks is not installed.**

## Requirements and install notes — 2026-10-20

When this fork was taken, all 13 plugin manifests required BB `>=0.43` and
Plugin SDK `>=0.4.87`, consistent with their README requirement lines. Since
BBP-79 (2026-12-05) the two plugins we install — `plugins/agent-roles` and
`plugins/role-picker` — require BB `>=0.51.0` and Plugin SDK `>=0.6.216`, and
their README badges and requirement lines say so. The other eleven manifests
are upstream's, stay pinned to `>=0.43` / `>=0.4.87`, and are not installed.
The root manifest declares Node `>=22.18`; upstream READMEs specify Node
22.19+ for development, a stricter documented prerequisite. Keep that
development prerequisite.

The upstream README install examples select upstream packages. The local
agent-roles installation uses this fork's `plugins/agent-roles` directory.
Keep upstream README and AGENTS.md identities intact; this file records the
fork name, origin, and local installation.

## Plugin SDK 0.6.216 and bb 0.51 (BBP-79)

Repinned both plugins with `bb plugin types .` and raised `engines.bbPluginSdk`
to `>=0.6.216` and `engines.bb` to `>=0.51.0`. `bb plugin types --check`,
`tsc --noEmit`, the tests and `bb plugin build` pass in a `sync/BBP-79`
worktree; nothing was reloaded or installed from there. `@get-bb/plugin-sdk`
stays a devDependency in both plugins.

SDK breaks and adoptions, one line each:

- `experimental_threadHeaderAction` is retired: the thread's agent role is now
  an `experimental_threadHeaderRow` under the thread header, which takes no
  space when the thread has no role (a header *action* would have made the
  passive, expandable badge a button that must run something). — `app.tsx`
- The Agent roles page is deferred with `experimental_lazy`: `app.js` went from
  49.5 kB to 1.2 kB and the page is a 41 kB chunk outside the entry. bb fetches
  and evaluates lazy chunks once startup settles (idle prefetch), so the code
  still loads in a session that never opens the page; the saving is that it is
  not part of the entry bb loads at startup. `RoleCard` and the role colour
  dots moved to `role-card.tsx` so the entry and the page share them without an
  import cycle. — `app.tsx`, `page.tsx`, `role-card.tsx`
- Failed requests show `experimental_showErrorToast`, which gives bb's own
  title and description (server message without the `HTTP <status>:` prefix,
  wording for network and lifecycle failures) instead of the raw message. RPC
  validation errors still show their per-field issues. — `page.tsx`
- The plugin's own cuts use `experimental_sliceUtf16Head`, so a thread title,
  CLI listing, job title or job comment never ends in half an emoji. —
  `server.ts`, `role-jobs.ts`
- Icons are drawn through the host (`experimental_Icon`): the vendored renderer,
  `icon-extended.tsx`, `icon-registry.ts` and the two `@hugeicons/*` runtime
  dependencies are gone, so a Git install no longer pulls the hugeicons set and
  each plugin no longer keeps a private icon registry. Every name either plugin
  draws was checked against bb 0.51's own icon map first (55 core + 125
  extended names): `ArrowRight`, `ArrowUpRight`, `Check`, `ChevronLeft`, `Code`,
  `Copy`, `Edit`, `Layers`, `Loading`, `MessageSquare`, `Play`, `Plus`,
  `RotateCcw`, `Star`, `Trash2`, `X`, plus the fallback `Zap` and the nav icon
  `UserRound` — all present, none substituted. Agent Roles' frontend drops from
  168,299 B to 46,371 B (the 110 kB hugeicons chunk and the 7 kB
  `icon-extended` chunk are gone); Role Picker's bundle is byte-identical
  because its entry never rendered an `Icon`. — `components/ui/icon.tsx` in
  both plugins
- The npm package lists ship what the build emits: `*.tsx` and `dist/chunks`
  were missing, so a packed Agent Roles could not load its frontend. Both
  `files` lists now carry every chunk named in `dist/app.meta.json`. —
  `package.json` in both plugins

Deliberately not adopted: `experimental_useRpcQuery` / `experimental_useRpcMutation`.
The page reads through the plugin's own realtime channels (`roles-changed`,
`runs-changed`) and the runs list polls while a run is open; moving to SDK live
reads needs `bb.rpc.experimental_invalidate` tags in the server code, which
changes when data refreshes rather than removing a defect.

## Our changes

| Change | Main files |
|---|---|
| One placement rule for every role thread (BBP-48, fixing BBP-45). `bb role spawn --thread`, `bb role chat`, `bb role run`, the Agent roles page (Chat now, Chat with, Run) and every team-run step hand `spawnRole` a placement request, and `placement.ts` resolves it: an explicit `--environment` or `--machine <id-or-name>` (that machine's project checkout; not both); else the calling thread's environment, only when that thread is in the target project (a call from another project's thread used to fail with `409 Environment belongs to a different project`); else the caller's machine if the project has a local checkout there; else the project's only local checkout; else bb's project default. That default resolves on the bb server's machine because the plugin calls bb from there, which is why `role spawn` 404'd where `thread spawn` worked, and why page spawns and team runs used to land on the bb server's machine. `bb role run` takes `--machine`. The page passes its open thread as the caller. The RPC inputs `role_spawn`, `role_chat` and `runs_start` take `callerThreadId` and `hostId`; `environmentId` with `hostId` is an error. | `placement.ts`; `spawnRole`, `projectFor`, `placementFor` and the RPC handlers in `server.ts`; `SpawnBox`, `RoleJobs`, `RunBox` in `app.tsx`; tests in `server.test.ts` |
| Role jobs are one module (BBP-49): filing (`bb role spawn` without `--thread`), opening (`bb role chat`, Chat with), listing (`bb role tasks`, the page's Jobs list) and posting a role thread's answer to its job. It reaches Tasks only through a `BbTasksRunner`: `tasks-cli.ts` runs `bb tasks … --json`, tests use `memory-tasks.ts`. `sync.ts` is now only about sync. Listing makes one `bb tasks list` call (it used to run `bb tasks show` once per job, up to 200 per page refresh). A job's threads now come from the threads this plugin opened for it (`role_threads`), not from the task's attachments, so a thread attached to a role job by other means no longer shows under Open thread. `server.ts` exports `agentRoles(bb, { tasksRunner })` for tests; the default export is unchanged. | `role-jobs.ts`, `tasks-cli.ts`, `memory-tasks.ts`; wiring in `server.ts`; tests in `role-jobs.test.ts`, `server.test.ts` |
| `bb role create <slug>` and `bb role update <role>` create and edit roles from the CLI, through the same validation as the Agent roles page. `--instructions-file` reads a file on the bb server's machine; `inherit` clears provider, model, reasoning or permission. Both report when instructions exceed what a role thread receives (about 3,700 characters after the role header), because bb otherwise truncates them silently. Teams are still edited only on the page, and there is no CLI delete. | `create`/`update` cases and `roleFieldsFrom`, `roomNote` in `server.ts`; the briefing budget in `thread-role.ts` (shared with `bb.agents.configure`) |
| One module owns a thread's role (BBP-60, fixing BBP-46): `thread-role.ts` holds this plugin's thread-metadata keys (`roleId`, `roleSlug`, `roleName`, `roleColor`, `taskKey`), one precedence (the metadata, where Role Picker changes and clears roles, then the role the thread was spawned with in `role_threads`), clearing (an empty `roleSlug` means no role) and the briefing (header, 3,900-character budget, truncation). `bb.agents.configure`, the `thread_role` RPC (header badge), the job report on `thread.idle` and the CLI's cut-off warning all go through it. Before, the badge read `role_threads` first, so after Role Picker changed or cleared a spawned thread's role the badge kept the old role while the thread got the new instructions. A job report now names the thread's current role (`**Agent**` when cleared). Role Picker's `prepare` and `current` use its own copy of `roleMetadata` and `metadataRoleSlug` (`plugins/role-picker/role-metadata.ts`), because bb's server builds each plugin from its own folder and rejects imports that leave it; `role-metadata.test.ts` fails if the copy drifts from `thread-role.ts`. Metadata keys and table shape are unchanged. Mostly upstream-owned lines. | `thread-role.ts`; `configure`, `thread_role`, `roomNote`, `spawnRole` metadata and the role-jobs wiring in `server.ts`; `report` in `role-jobs.ts`; `prepare`/`current` and `role-metadata.ts` in `plugins/role-picker`; tests in `thread-role.test.ts`, `server.test.ts`, `role-picker/role-metadata.test.ts` |
| Role Picker lists only Agent Roles (no `· Agent Roles` suffix). Its six local presets appear only when Agent Roles is unavailable or has no roles; `prepare` still resolves them, so a thread that already uses one keeps working (the picker shows it as "Unavailable role" until another is chosen). | `list` in `plugins/role-picker/server.ts`; test in `server.test.ts` |
| Both plugins' `npm run check` fails when server or app source imports a file outside the plugin folder (BBP-60). bb's server rebuilds path-installed plugins from source and rejects those imports, though a local `bb plugin build` accepts them; that is what rolled back the first BBP-60 candidate (`39571b1`). Tests may still import across plugins, since they aren't bundled. | `scripts/check-plugin-imports.mjs`; `check` in `plugins/agent-roles/package.json` and `plugins/role-picker/package.json` |
| Cache-optimal role context injection + merged composer picker in `agent-roles`: separated immutable boot-time `initialRoleSlug` (drives `bb.agents.configure`) from active `roleSlug` (drives the header badge, composer picker and job reports). Folded the composer role picker (`composer-role-picker.tsx`, `submit-bridge.ts`, `composer_prepare` RPC) directly into `agent-roles`, eliminating `role-picker` as a separate installed plugin, `shared:` slug prefixing, and cross-plugin RPC hops. Turn-1 roles enter the system/developer prompt via `originPluginId: "agent-roles"` + `pluginMetadata` (zero user-turn duplication); mid-thread switches/adds/clears emit a single one-shot `agent-only` transition block on the changed turn only, commit via `thread_role_set` (preserving `initialRoleSlug` and publishing `thread-roles-changed` for live badge/picker updates), and leave unchanged turns untouched. Moved per-thread `taskKey` out of `roleBriefing` into turn-1 `agent-only` input for cross-thread prefix caching, raised `INSTRUCTION_BUDGET` from 3,900 to 32,000, dropped the redundant `::agent-role` output directive, and made `contributeInstructions` static. | `plugins/agent-roles/{thread-role,shared,server,submit-bridge,composer-role-picker,app}.*`; tests in `plugins/agent-roles/*.test.ts` |
| Composer role picker on phones (BBP-95): bb's responsive popover (bottom drawer), and an unsent pick is parked in `submit-bridge.ts` while the composer is collapsed, because bb unmounts composer actions then. | `plugins/agent-roles/{composer-role-picker.tsx,submit-bridge.ts,components/ui/popover.tsx}`; tests in `server.test.ts` |

Keep the plugin ids `agent-roles` and `role-picker`: their roles, teams, runs and thread role selections live in BB's data under those ids. Rebuild either with `bb plugin build plugins/<id>` and reload it.

## Taking an upstream update

```sh
bash "/Users/huntsyea/Dev/bb-plugins/sync-forks.sh"
```

The root [sync-forks.sh](/Users/huntsyea/Dev/bb-plugins/sync-forks.sh)
fetches and reports upstream changes; it does not merge or deploy.
Prepare the selected `agent-roles/vX.Y.Z` tag in an isolated `sync/<KEY>`
worktree. Preserve the fork changes above, record the rollback commit, and
validate `plugins/agent-roles` there. Report conflicts, results, and engine/SDK
compatibility to Warden. Follow the
[Warden reload protocol (ADR-0001)](/Users/huntsyea/Dev/bb-plugins/docs/adr/0001-warden-reload-approval.md)
before fast-forwarding the installed checkout or reloading. Warden must obtain
Hunter's approval and agree where agent-roles fits in the deployment order.
