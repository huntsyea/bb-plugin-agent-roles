import { useEffect, useRef, useState } from 'react';
import { definePluginApp, useComposer, useRpc } from '@get-bb/plugin-sdk/app';
import * as Popover from '@radix-ui/react-popover';
import { Button } from './components/ui/button';
import type { Role, rpcContract } from './server';
import './app.css';
import { targets, mountBridge, type Selection, type Target } from './submit-bridge';

function RolePicker() {
  const composer = useComposer();
  const rpc = useRpc<typeof rpcContract>();
  const [open, setOpen] = useState(false);
  const [roles, setRoles] = useState<Role[]>([]);
  const [selected, setSelected] = useState<Role | null>(null);
  const [committed, setCommitted] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const touched = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const snapshot = useRef<Selection | null>(null);
  const scope = composer.scope;
  const selectedSlug = selected?.slug ?? null;

  // Only arm the submit bridge when a role is chosen on a new thread, OR when
  // the user actually changed/added/cleared the role on an existing thread.
  // Unchanged follow-up turns pass through native fetch untouched (zero extra
  // tokens, zero RPCs, 100% prefix cache preservation).
  const hasPendingChange = scope.kind === 'new-thread'
    ? selectedSlug !== null
    : loaded && selectedSlug !== committed;

  snapshot.current = hasPendingChange
    ? {
        roleSlug: selectedSlug,
        threadId: scope.kind === 'thread' ? scope.threadId : null,
        projectId: scope.kind === 'new-thread' ? scope.projectId : null,
        text: composer.text,
      }
    : null;

  useEffect(() => {
    const target: Target = {
      element: () => root.current,
      read: () => snapshot.current,
      prepare: selection => rpc.call('prepare', { roleSlug: selection.roleSlug, threadId: selection.threadId }),
      commit: async selection => {
        if (!selection.threadId) return;
        // Clear snapshot synchronously so a rapid back-to-back send never
        // duplicates the one-shot transition block before React re-renders.
        snapshot.current = null;
        setCommitted(selection.roleSlug);
        await rpc.call('commit', { roleSlug: selection.roleSlug, threadId: selection.threadId });
      },
    };
    targets.add(target);
    return () => { targets.delete(target); };
  }, [rpc]);

  const scopeKey = JSON.stringify(composer.scope);
  useEffect(() => {
    let alive = true;
    touched.current = false;
    setSelected(null);
    setCommitted(null);
    setLoaded(composer.scope.kind !== 'thread');
    setOpen(false);
    setError('');
    if (composer.scope.kind === 'thread') {
      Promise.all([rpc.call('current', { threadId: composer.scope.threadId }), rpc.call('roles', null)]).then(([current, list]) => {
        if (!alive) return;
        setCommitted(current.roleSlug);
        setLoaded(true);
        if (!touched.current) {
          setSelected(
            list.roles.find(r => r.slug === current.roleSlug)
            ?? (current.roleSlug ? { id: 'unavailable', slug: current.roleSlug, name: 'Unavailable role', description: 'Choose another role or re-enable its source.', instructions: '', color: 'gray' } : null),
          );
        }
      }).catch(() => {
        if (alive) { setLoaded(true); setError('Could not read the thread role.'); }
      });
    }
    return () => { alive = false; };
  }, [scopeKey, rpc]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError('');
    rpc.call('roles', null).then(result => {
      if (alive) {
        setRoles(result.roles);
        setSelected(previous => result.roles.find(r => r.slug === previous?.slug) ?? previous);
      }
    }).catch(() => { if (alive) setError('Could not load roles. Try again.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, rpc]);

  return <div className="role-picker" ref={root}>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild><Button type="button" variant="ghost" size="sm" aria-label={selected ? `Agent role: ${selected.name}` : 'Choose an agent role'} className="role-picker-trigger" data-selected={Boolean(selected)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.25"/><path d="M5.5 20v-1.5a6.5 6.5 0 0 1 13 0V20"/></svg>
        {selected && <span>{selected.name}</span>}
      </Button></Popover.Trigger>
      <Popover.Portal><Popover.Content side="top" align="end" sideOffset={8} className="role-picker-menu" aria-label="Choose an agent">
        <div className="role-picker-heading">Agent</div>
        {loading ? <p role="status">Loading…</p> : error ? <p role="alert">{error}</p> : <div className="role-picker-list">
          <button type="button" aria-pressed={!selected} onClick={() => { touched.current = true; setSelected(null); setOpen(false); }}><span>No role</span>{!selected && <Check />}</button>
          {roles.map(role => <button type="button" key={role.slug} title={role.description} aria-pressed={selected?.slug === role.slug} onClick={() => { touched.current = true; setSelected(role); setOpen(false); }}><span>{role.name}</span>{selected?.slug === role.slug && <Check />}</button>)}
          {!roles.length && <p>No roles available. Reload the plugin.</p>}
        </div>}
        <div className="role-picker-note">{composer.scope.kind === 'new-thread' ? 'Injected in system prompt from message 1' : 'Applies once on your next message'} · in this thread</div>
      </Popover.Content></Popover.Portal>
    </Popover.Root>
  </div>;
}

function Check() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>;
}

export default definePluginApp(app => {
  app.contentScripts.register({ id: 'native-role-submit', mount: mountBridge });
  app.composer.customize({ id: 'role-picker', scopes: ['thread', 'new-thread'], actions: [{ id: 'choose-role', component: RolePicker }] });
});
