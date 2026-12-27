// A native Session in the store, made through the installed DSH session data and store services:
// writable data from the session data service, prepared by the store, flushed, then entered and announced. The store's
// older synchronous `create(id, options)`, `prepare(id, options)` and `fork(source, boundary, childId)` are gone, so every
// caller awaits these. `root` is a Cordis context with the session store and a session data provider mounted.
async function publish(root, data, mode) {
  const session = root.sessions.prepare(data, { mode });
  await data.flush();
  root.sessions.enter(session);
  root.sessions.announce(session);
  return session;
}

/** A fresh Session `id`, with the header metadata, and the inherited seed and its length for a forked one. */
export async function createNativeSession(root, id, { meta, seed, inheritedEventCount, workspace } = {}) {
  const session = await publish(root, await root.sessionData.create(id, meta, seed ? { seed, inheritedEventCount } : undefined), 'create');
  // A Session belongs to the Workspace that accounts its id, not to one that happens to share its cwd.
  if (workspace) await workspace.attachSession(session.id);
  return session;
}

/** The child `childId` of the open Session `source`, inheriting its events up to and including `at`. */
export async function forkNativeSession(root, source, childId, at) {
  return publish(root, await source.readonlyView().fork(childId, { at }), 'create');
}

/** The stored Session `id`, opened again as the app resumes it after a restart: a stored Session is never created twice. */
export async function restoreNativeSession(root, id) {
  return publish(root, await root.sessionData.open(id, { mode: 'write' }), 'restore');
}
