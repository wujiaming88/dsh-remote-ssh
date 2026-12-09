import React from 'react';
import { h, ui, useT, formatError, NativeIcon } from './shared.js';
import { createFreshSession } from './session-setup-model.js';

// Explicit creation avoids reusing a blank that already selected an Agent.
export function NewRemoteSession({ workspaceId, createSession, openSession, beginNavigation }) {
  const t = useT(), controller = React.useRef(null);
  const [status, setStatus] = React.useState({ busy: false, error: null });
  React.useLayoutEffect(() => {
    const action = createFreshSession({ createSession, openSession, beginNavigation,
      changed: patch => setStatus(current => ({ ...current, ...patch })) });
    controller.current = action;
    return () => action.dispose();
  }, []);
  return h('span', { className: 'rssh-new-session' },
    // The app's own mark for a new conversation, one icon control among the icon controls beside it: its word is its name for what cannot see the mark.
    h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-header-control', 'aria-label': t('session.setup.new'), loading: status.busy, onClick: () => controller.current?.run(workspaceId), title: t('session.setup.newHint') },
      h(NativeIcon, { name: 'new-session', size: 15 })),
    status.error ? h('span', { role: 'alert', className: 'rssh-new-session-error' }, formatError(status.error)) : null);
}
