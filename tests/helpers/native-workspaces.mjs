import { join } from 'node:path';

/** Mount the installed WorkspaceRegistry over isolated native storage, including its durable membership index. */
export async function mountNativeWorkspaces(root, directory) {
  const [persistence, storage, json, domain, workspace] = await Promise.all([
    import('@deepseek-ai/dsh-session-persistence-jsonl'), import('@deepseek-ai/dsh-storage'),
    import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'), import('@deepseek-ai/dsh-workspace'),
  ]);
  await root.plugin(persistence, { root: join(directory, 'native-logs'), compression: 'none' });
  await root.plugin(storage.Storage);
  await root.plugin(json, { root: join(directory, 'native-storage') });
  await root.plugin(domain, { backend: 'json' });
  await root.plugin(workspace.WorkspaceRegistry);
  return root.workspaceRegistry;
}
