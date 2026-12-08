---
name: role-picker
description: Choose a specialist role for the current BB thread using the composer control before the microphone.
---
Select a role, then send normally with Enter or the native submit button. The role applies to the SAME thread from the next message; a new thread starts with the role on its first message. Never spawn a child thread merely because the user selected a role. No separate dispatch button exists.

Works independently with six built-in specialists. Agent Roles is optional and adds custom profiles. The role supplies instructions; the composer's provider, model, permissions, environment, attachments and mentions remain intact. “No role” removes the specialist persona on the next send. Existing role selection persists in Role Picker metadata; companion metadata is updated when Agent Roles is enabled. An unsent selection is local to that composer and resets on plugin reload.

Implementation: a full-trust content script decorates native same-origin create/send requests. New threads attach `originPluginId` and `pluginMetadata` (with immutable `initialRoleSlug`) so the role enters the system/developer prompt via `bb.agents.configure` on turn 1 with zero user-turn duplication. Mid-thread switches, additions, or clears inject a single one-shot `agent-only` transition block on that turn only and commit updated active metadata after the send succeeds, leaving unchanged turns untouched and keeping system prompts cache-stable across cold resumes. Failed preparation aborts normal submission. The SDK hides actions in compact layout. Recheck routes and request contracts when upgrading BB.
