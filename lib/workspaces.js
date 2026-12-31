import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, relative, posix, isAbsolute } from 'node:path';
import { error, remotePath, quote } from './ssh.js';
import { normalizeHostRuntimeDefaults, normalizeWorktreeRecord, validateWorkspace } from './config.js';
import { workspaceBaseTitle, workspaceModeTitle } from './workspace-mode.js';
import { inside } from './files.js';
import { runPython } from './files.js';

// Left in a managed folder by unregister, so that the folder is never taken up again as the workspace it was.
const UNREGISTERED = '.remote-ssh-unregistered';

const WORKTREE_SCRIPT = `import os,sys,subprocess,json
act,repo,branch,base=sys.argv[1:]; repo=os.path.realpath(os.path.expanduser(repo))
def git(*args): return subprocess.run(['git','-C',repo,*args],capture_output=True,text=True,timeout=50)
try:
 root=git('rev-parse','--show-toplevel')
 if root.returncode: raise ValueError(root.stderr.strip() or 'Not a Git repository')
 repo=root.stdout.strip()
 if act=='list':
  r=git('worktree','list','--porcelain','-z'); entries=[]; item={}
  if r.returncode: raise ValueError(r.stderr)
  for field in r.stdout.split('\\0'):
   if field.startswith('worktree '):
    if item: entries.append(item)
    item={'path':field[9:],'branch':''}
   elif field.startswith('branch '): item['branch']=field[18:] if field.startswith('branch refs/heads/') else field[7:]
  if item: entries.append(item)
  print(json.dumps({'ok':True,'repo':repo,'worktrees':entries}))
 else:
  valid=git('check-ref-format','--branch',branch)
  if valid.returncode: raise ValueError('Invalid Git branch')
  path=os.path.join(os.path.dirname(repo),os.path.basename(repo)+'-'+branch.replace('/','-'))
  existing=git('show-ref','--verify','--quiet','refs/heads/'+branch).returncode==0
  args=['worktree','add']+([] if existing else ['-b',branch])+['--',path]+([branch] if existing else [base] if base else [])
  result=git(*args)
  out={'repo':repo,'path':path,'branch':branch,'owned':result.returncode==0}
  if result.returncode: print(json.dumps({'ok':False,'code':'worktree_create_failed','error':result.stderr.strip(),'worktreeCreated':None,'recovery':out})); sys.exit(1)
  print(json.dumps({'ok':True,**out}))
except Exception as e: print(json.dumps({'ok':False,'code':'worktree_failed','error':str(e)})); sys.exit(1)
`;
export function requireBypassConfirmation(args, next, previous) {
  if (next.permission === 'bypass' && previous?.permission !== 'bypass' && args.confirmBypass !== true) throw error('confirmation_required', 'Bypass permissions require explicit user confirmation');
}
export function createWorkspaces({ configuration, registry, runtime, ssh, stateDir, bindings, store }) {
  const removing = new Set(); let tail = Promise.resolve();
  const serialize = action => { const task = tail.then(action); tail = task.catch(() => {}); return task; };
  const managed = join(stateDir, 'workspaces');
  /** The folder of a managed workspace that holds `cwd`, when there is one. */
  const folderOf = cwd => { const rel = relative(managed, cwd); return rel && !rel.startsWith('..') && !isAbsolute(rel) ? join(managed, rel.split(/[\\/]/)[0]) : null; };
  const canonical = async path => { try { return await realpath(path); } catch (e) { if (e.code === 'ENOENT') return path; throw e; } };
  /**
   * What the plugin's own store says of a managed folder: the profile its conversations were bound to and the remote path of the
   * folder itself, read from the bindings and the conversations of that workspace and never written.
   */
  async function known(folder) {
    const id = basename(folder);
    const records = [...(await bindings.load()).values(), ...(store?.list?.() ?? [])].filter(record => record?.workspaceId === id && typeof record.profileId === 'string' && record.profileId && typeof record.configuredRemotePath === 'string' && record.configuredRemotePath.startsWith('/') && typeof record.cwd === 'string' && isAbsolute(record.cwd));
    const own = []; for (const record of records) if (inside(folder, await canonical(record.cwd))) own.push(record);
    if (!own.length) return null;
    const profileIds = new Set(own.map(record => record.profileId)); if (profileIds.size !== 1) return null;
    // A conversation bound in a folder below the mirror was given the remote path of that folder.
    const roots = new Set(own.map(record => posix.resolve('/', record.configuredRemotePath, ...Array(relative(folder, record.cwd).split(/[\\/]/).filter(Boolean).length).fill('..'))));
    if (roots.size !== 1) return null;
    const owners = new Set(own.map(record => registry.resolveBySession(record.dshSessionId || record.sessionId)?.id).filter(Boolean));
    if (owners.size !== 1) return null;
    return { id, profileId: own[0].profileId, remotePath: [...roots][0], shellWorkspaceId: [...owners][0] };
  }
  /**
   * Takes up again, as the remote workspace it is, a managed folder the configuration no longer lists: the application still
   * holds the folder as a workspace, the plugin's own store still knows it and the plugin never unregistered it.
   */
  async function adopt(cwd) {
    return serialize(async () => {
      const folder = folderOf(cwd); if (!folder) return null;
      const root = await realpath(folder).catch(e => { if (e.code === 'ENOENT') return null; throw e; }); if (!root) return null;
      const listed = configuration.snapshot().workspaces.find(w => w.id === basename(root) || inside(w.mirrorPath, cwd) || inside(root, w.mirrorPath));
      if (listed) return listed;
      if (await readFile(join(root, UNREGISTERED), 'utf8').then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; })) return null;
      // A directory is no longer an identity: never adopt an ambiguous native workspace.
      const candidates = await registry.findByMainDirectory(root); if (candidates.length !== 1) return null;
      const native = candidates[0];
      const record = await known(root); if (record?.shellWorkspaceId !== native.id) return null;
      const workspace = validateWorkspace({ id: record.id, profileId: record.profileId, title: workspaceBaseTitle(native.title) || record.remotePath.split('/').filter(Boolean).pop(), mirrorPath: root, remotePath: record.remotePath, shellWorkspaceId: native.id });
      await configuration.update(snapshot => ({ ...snapshot, workspaces: [...snapshot.workspaces, workspace] }));
      return workspace;
    });
  }
  /** At the Host's start: every managed folder the configuration no longer lists, each on its own. */
  async function adoptKnown() {
    const taken = [];
    for (const name of await readdir(managed).catch(() => [])) {
      try { const workspace = await adopt(join(managed, name)); if (workspace) taken.push(workspace); }
      catch (e) { taken.push({ id: name, error: e.code || e.message }); }
    }
    return taken;
  }
  const matches = (record, ws) => ws.mode === 'host-runtime'
    ? record.workspaceId === ws.id || (record.cwd && inside(ws.mirrorPath, record.cwd))
    : record.profileId === ws.profileId && (record.workspaceId === ws.id || record.cwd && inside(ws.mirrorPath, record.cwd));
  const remoteUnconfirmed = record => !!record.remoteExecution && record.remoteExecution.taskStatus !== 'closed';
  const markUnregistered = async ws => { if (inside(managed, ws.mirrorPath) && ws.id === basename(ws.mirrorPath)) await writeFile(join(ws.mirrorPath, UNREGISTERED), JSON.stringify({ workspaceId: ws.id, unregisteredAt: new Date().toISOString() }) + '\n'); };
  const running = record => remoteUnconfirmed(record) || record.alive || record.status === 'starting' || record.busy || record.pendingTurns > 0 || record.pendingPermissions?.length || record.pendingElicitations?.length;
  function requireRemoteTermination(records) {
    const pending = records.filter(remoteUnconfirmed);
    if (pending.length) throw Object.assign(error('remote_execution_active', 'Durable remote Sessions may still be running. Explicitly close them and confirm remote termination before removing their recovery configuration'), { details: { activeSessionIds: pending.map(record => record.id) } });
  }
  async function shutdown(ws) {
    const records = runtime.list({}).filter(record => matches(record, ws));
    requireRemoteTermination(records);
    for (const record of records) {
      if (record.runtimeMode === 'host') {
        if (record.status !== 'closed') {
          try { await runtime.resume(record.id); } catch { /* close below reports an unconfirmed remote Runtime */ }
          await runtime.close(record.id, { preserveHistory: true });
        }
      } else await runtime.shutdownSession(record.id, { reason: 'workspace-unregistered' });
    }
  }
  function assertAvailable(id) { if (removing.has(id)) throw error('workspace_removing', 'Workspace is being removed'); }
  async function register(args, owned) {
    const profile = configuration.profile(args.profileId); remotePath(args.remotePath);
    const previous = configuration.snapshot().workspaces.find(w => w.profileId === profile.id && w.remotePath === args.remotePath);
    if (Object.hasOwn(args, 'backend')) throw error('workspace_backend_unsupported', 'Choose the Agent and permissions when creating a Session, not on the workspace');
    const id = previous?.id || randomUUID(); const directory = previous?.mirrorPath || join(stateDir, 'workspaces', id);
    await mkdir(directory, { recursive: true });
    const title = workspaceBaseTitle(String(args.title || previous?.title || args.remotePath.split('/').filter(Boolean).pop() || profile.name)) || profile.name;
    const displayTitle = workspaceModeTitle('remote', title);
    const native = previous ? registry.get(previous.shellWorkspaceId) : await registry.create(directory, displayTitle);
    if (!native) throw error('workspace_removed', 'The native workspace for this registration no longer exists');
    const mirrorPath = registry.environments.mainDirectory(native.defaultEnvironmentId);
    if (mirrorPath !== await realpath(directory)) throw error('workspace_environment_changed', 'The native workspace no longer starts in its registered mirror directory');
    if (native.title !== displayTitle) await native.setTitle(displayTitle);
    const workspace = validateWorkspace({ id, profileId: profile.id, title, remotePath: args.remotePath, mirrorPath, shellWorkspaceId: native.id, ...(previous?.backend ? { backend: previous.backend } : {}), worktree: owned || previous?.worktree });
    const result = await configuration.update(snapshot => ({ ...snapshot, workspaces: [...snapshot.workspaces.filter(w => w.id !== id), workspace] }));
    return { ok: true, workspace, workspaceId: native.id, mirrorPath, workspaces: result.workspaces, reused: !!previous };
  }
  async function create(args) {
    return serialize(async () => {
      if (Object.hasOwn(args, 'backend')) throw error('workspace_backend_unsupported', 'Choose the Agent and permissions when creating a Session, not on the workspace');
      if (!args.worktree) return register(args);
      const { branch, base = '' } = args.worktree;
      if (typeof branch !== 'string' || !branch || branch.startsWith('-') || /[\0\r\n]/.test(branch) || typeof base !== 'string' || base.startsWith('-') || /[\0\r\n]/.test(base)) throw error('invalid_worktree', 'Invalid worktree branch/base');
      const created = await runPython(ssh, configuration.profile(args.profileId), WORKTREE_SCRIPT, ['create', remotePath(args.remotePath), branch, base], { timeoutMs: 60000 });
      if (!created.ok) return created;
      const worktree = normalizeWorktreeRecord(created);
      try { return { ...await register({ ...args, remotePath: created.path }, worktree), worktreeCreated: true, worktree }; }
      catch (e) { return { ok: false, code: 'worktree_registration_failed', error: e.message, worktreeCreated: true, recovery: worktree }; }
    });
  }
  /**
   * A Host Runtime workspace is a second DSH workspace for a local directory.
   * DSH's public `create` returns the first workspace with that directory, so a
   * fresh workspace is made at a private temporary directory and its saved
   * environment is then pointed at the user's directory. The temporary
   * directory is removed once the environment no longer names it.
   */
  async function createHostRuntime(args) {
    return serialize(async () => {
      if (!args || typeof args.path !== 'string' || !isAbsolute(args.path)) throw error('invalid_workspace', 'A local absolute directory is required');
      const defaults = normalizeHostRuntimeDefaults(args.defaults);
      if (defaults?.profileId) configuration.profile(defaults.profileId);
      let local;
      try { local = await realpath(args.path); }
      catch { throw error('invalid_workspace', 'The local directory does not exist or cannot be accessed'); }
      let info;
      try { info = await stat(local); }
      catch { throw error('invalid_workspace', 'The local directory does not exist or cannot be accessed'); }
      if (!info.isDirectory()) throw error('invalid_workspace', 'The local path is not a directory');
      const existing = configuration.snapshot().workspaces.find(w => w.mode === 'host-runtime' && w.mirrorPath === local);
      if (existing) return { ok: true, workspace: existing, workspaceId: existing.shellWorkspaceId, mirrorPath: local, workspaces: configuration.snapshot().workspaces, reused: true };
      const id = randomUUID();
      const title = workspaceBaseTitle(String(args.title || basename(local))) || basename(local);
      // DSH's public create(path) returns the first workspace at a directory.
      // An existing native workspace stays first so it remains the native one;
      // a fresh directory gets only this Host Runtime workspace.
      const nativeSibling = (await registry.findByMainDirectory(local))[0] || null;
      const workspaceTitle = workspaceModeTitle('host-runtime', title);
      const temporary = join(stateDir, 'host-runtime-workspaces', id);
      await mkdir(temporary, { recursive: true });
      let native;
      try {
        native = await registry.create(temporary, workspaceTitle);
        await registry.environments.setResources(native.defaultEnvironmentId, [{ kind: 'dir', path: local }]);
        // New DSH workspaces are prepended; keep the native sibling ahead of
        // this one so create(local) continues to return the native workspace.
        if (nativeSibling) await registry.insertBefore(nativeSibling.id, native.id);
      } catch (e) {
        try { if (native) await registry.delete(native.id); } catch {}
        try { await rm(temporary, { recursive: true, force: true }); } catch {}
        throw e;
      }
      try { await rm(temporary, { recursive: true, force: true }); } catch {}
      try {
        const workspace = validateWorkspace({ id, mode: 'host-runtime', profileId: '', title, remotePath: local, mirrorPath: local, shellWorkspaceId: native.id, ...(defaults ? { defaults } : {}) });
        const result = await configuration.update(snapshot => ({ ...snapshot, workspaces: [...snapshot.workspaces, workspace] }));
        return { ok: true, workspace, workspaceId: native.id, mirrorPath: local, workspaces: result.workspaces };
      } catch (e) {
        // The config write failed after the DSH workspace was made: leave no
        // workspace the plugin does not know about, and keep the error.
        try { await registry.delete(native.id); } catch {}
        throw e;
      }
    });
  }
  async function unregister(ws) {
    await shutdown(ws);
    await markUnregistered(ws);
    if (ws.shellWorkspaceId && registry.get(ws.shellWorkspaceId)) await registry.delete(ws.shellWorkspaceId);
    const result = await configuration.update(snapshot => ({ ...snapshot, workspaces: snapshot.workspaces.filter(w => w.id !== ws.id) }));
    return { ok: true, workspaces: result.workspaces, historyPreserved: true, filesPreserved: true };
  }
  /** Give plugin workspaces their mode glyph, remove the old Host Runtime suffix, and clean legacy empty siblings. */
  async function normalizeWorkspaceTitles() {
    const snapshot = configuration.snapshot();
    for (const ws of snapshot.workspaces) {
      const host = ws.shellWorkspaceId ? registry.get(ws.shellWorkspaceId) : undefined;
      const base = basename(ws.mirrorPath || '');
      const wsBase = workspaceBaseTitle(ws.title) || base;
      if (!host || !base) continue;
      const mode = ws.mode === 'host-runtime' ? 'host-runtime' : 'remote';
      const hostTitle = String(host.title || '');
      const legacyHostTitle = hostTitle === base || hostTitle === `${base} · Host Runtime`;
      if (mode === 'host-runtime' && legacyHostTitle) {
        let others = [];
        try { others = (await registry.findByMainDirectory(ws.mirrorPath)).filter(other => other.id !== host.id); } catch {}
        for (const other of others) {
          if (workspaceBaseTitle(other.title) !== base || other.sessionIds.length) continue;
          if (snapshot.workspaces.some(record => record.shellWorkspaceId === other.id)) continue;
          const hostAt = Date.parse(host.createdAt), otherAt = Date.parse(other.createdAt);
          if (!Number.isFinite(hostAt) || !Number.isFinite(otherAt) || otherAt > hostAt || hostAt - otherAt > 2000) continue;
          try { await registry.delete(other.id); } catch {}
        }
      }
      const hostBase = workspaceBaseTitle(hostTitle) || base;
      const generic = !wsBase || wsBase === '~';
      const titleBase = generic ? (hostBase || wsBase) : wsBase;
      const display = workspaceModeTitle(mode, titleBase);
      if (display && host.title !== display && typeof host.setTitle === 'function') {
        try { await host.setTitle(display); } catch {}
      }
    }
  }
  async function remove(args) {
    return serialize(async () => {
      const ws = configuration.snapshot().workspaces.find(w => w.id === args.id);
      if (!ws) return { ok: true, workspaces: configuration.snapshot().workspaces };
      removing.add(ws.id); try { return await unregister(ws); } finally { removing.delete(ws.id); }
    });
  }
  async function removeWorktree(args) {
    return serialize(async () => {
      const ws = configuration.snapshot().workspaces.find(w => w.id === args.workspaceId);
      if (!ws) throw error('workspace_not_found', 'Workspace not found');
      const owned = normalizeWorktreeRecord(ws.worktree);
      if (!owned || owned.path !== ws.remotePath) throw error('worktree_not_owned', 'Only a recorded owned worktree can be removed');
      if (args.confirm !== true) throw error('confirmation_required', 'Removing the remote worktree requires explicit confirmation');
      removing.add(ws.id);
      try {
        const active = runtime.list({}).filter(r => matches(r, ws) && running(r));
        if (active.length) return { ok: false, code: 'worktree_active', error: 'Stop and archive the running Sessions first', activeSessionIds: active.map(r => r.id) };
        const profile = configuration.profile(ws.profileId);
        const list = await runPython(ssh, profile, WORKTREE_SCRIPT, ['list', owned.repo, '', '']);
        if (!list.ok) return list;
        if (list.worktrees[0]?.path === owned.path || !list.worktrees.some(w => w.path === owned.path && w.branch === owned.branch)) throw error('worktree_binding_mismatch', 'Git worktree registration no longer matches the owned record');
        const result = await ssh.run(profile, 'git -C ' + quote(owned.repo) + ' worktree remove -- ' + quote(owned.path), { timeoutMs: 60000 });
        if (!result.ok) return { ok: false, code: 'worktree_remove_failed', error: result.error, worktreeRemoved: false };
        try { return { ...await unregister(ws), worktreeRemoved: true, branchPreserved: true }; }
        catch (e) { return { ok: false, code: 'worktree_unregister_failed', error: e.message, worktreeRemoved: true, recovery: { ...owned, workspaceId: ws.id } }; }
      } finally { removing.delete(ws.id); }
    });
  }
  async function update(args) {
    return serialize(async () => {
      const ws = configuration.snapshot().workspaces.find(w => w.id === args.id);
      if (!ws) throw error('workspace_not_found', 'Workspace not found');
      if (args.remotePath !== undefined && args.remotePath !== ws.remotePath) throw error('workspace_path_immutable', 'Create another workspace instead of changing its identity');
      if (Object.hasOwn(args, 'backend')) throw error('workspace_backend_unsupported', 'Workspace backend settings are read-only legacy metadata; choose the Agent per Session');
      const requested = args.title !== undefined ? String(args.title) : ws.title;
      const title = workspaceBaseTitle(requested) || workspaceBaseTitle(ws.title) || ws.title;
      const next = validateWorkspace({ ...ws, title });
      const native = registry.get(ws.shellWorkspaceId);
      if (native) {
        const display = workspaceModeTitle(ws.mode === 'host-runtime' ? 'host-runtime' : 'remote', title);
        if (display && native.title !== display) await native.setTitle(display);
      }
      const result = await configuration.update(snapshot => ({ ...snapshot, workspaces: snapshot.workspaces.map(w => w.id === next.id ? next : w) }));
      return { ok: true, workspace: next, workspaces: result.workspaces };
    });
  }
  async function removeProfile(args) {
    return serialize(async () => {
      const all = configuration.snapshot(); const owned = all.workspaces.filter(w => w.profileId === args.id);
      for (const ws of owned) removing.add(ws.id);
      try {
        const records = runtime.list({}).filter(record => record.profileId === args.id);
        requireRemoteTermination(records);
        for (const record of records) await runtime.shutdownSession(record.id, { reason: 'profile-unregistered' });
        for (const ws of owned) { await markUnregistered(ws); if (ws.shellWorkspaceId && registry.get(ws.shellWorkspaceId)) await registry.delete(ws.shellWorkspaceId); }
        const result = await configuration.update(snapshot => ({ ...snapshot, profiles: snapshot.profiles.filter(p => p.id !== args.id), workspaces: snapshot.workspaces.filter(w => w.profileId !== args.id) }));
        return { ok: true, profiles: result.profiles, workspaces: result.workspaces, historyPreserved: true, filesPreserved: true };
      } finally { for (const ws of owned) removing.delete(ws.id); }
    });
  }
  return { create, createHostRuntime, update, remove, removeWorktree, removeProfile, assertAvailable, adopt, adoptKnown, normalizeWorkspaceTitles, known };
}
