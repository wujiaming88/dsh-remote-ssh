import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'acorn';
const root=fileURLToPath(new URL('..',import.meta.url));
const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const read=path=>readFileSync(join(root,path),'utf8');

test('bundle has one modern plugin and no native configuration overrides',()=>{
 const patch=read('cordis.patch.yml');
 assert.match(patch,/- insert:/);assert.match(patch,/id: remote-ssh/);
 assert.doesNotMatch(patch,/better-sidebar|terminal-controller|!!js|shell:/);
 assert.equal(pkg.scripts.test,'node --test tests/*.test.mjs');
 assert.ok(pkg.files.includes('lib/*.js'));
});
test('all production Host modules are reachable from the actual package entries',()=>{
 const seen=new Set();
 function visit(path){path=resolve(path);if(seen.has(path))return;seen.add(path);assert.ok(existsSync(path),path);
  const tree=parse(readFileSync(path,'utf8'),{ecmaVersion:'latest',sourceType:'module'});
  for(const node of tree.body){const spec=node.source?.value;if(spec?.startsWith('.'))visit(resolve(dirname(path),spec));}
 }
 visit(join(root,'lib/index.js'));visit(join(root,'lib/client.js'));
 // This executable is uploaded as data, not imported into the Host process.
 assert.match(read('build-remote.mjs'),/lib\/durable-worker\.js/);
 assert.match(read('build-remote.mjs'),/lib\/durable-worker-bundle\.js/);
 assert.match(read('lib/durable-launch.js'),/new URL\(['"]\.\/durable-worker-bundle\.js['"],import\.meta\.url\)/);
 assert.match(pkg.scripts.build,/node build-remote\.mjs/);
 visit(join(root,'lib/durable-worker.js'));visit(join(root,'lib/durable-worker-bundle.js'));
 const files=readdirSync(join(root,'lib')).filter(name=>name.endsWith('.js')).map(name=>resolve(root,'lib',name));
 assert.deepEqual(files.filter(file=>!seen.has(file)),[],'unreachable production files must be deleted');
});
test('no legacy transport, native monkeypatches, or dormant UI implementations remain',()=>{
 const files=[...readdirSync(join(root,'lib')).filter(name=>name.endsWith('.js')).map(name=>'lib/'+name),
  ...readdirSync(join(root,'src/client')).filter(name=>name.endsWith('.js')).map(name=>'src/client/'+name)];
 for(const file of files)assert.doesNotMatch(read(file),/local-wrapper|legacyNativeFsBridge|installFsReadBridge|installFsWriteBridge|dsh-better-sidebar|body:has\(\.ra-acp|RemoteAgentsPanel|AgentFilesModal|syncDown|syncUp|tmux|__DSH_MODULES__/i,file);
  assert.ok(!existsSync(join(root,'src/client-main.js')));assert.ok(!existsSync(join(root,'lib/client-ui.js')));
});
test('no client module watches the document or searches the session list\u2019s rows for their titles: a row\u2019s decoration is drawn through the Sidebar\u2019s own seat',()=>{
  // The plugin's guide (dsh-agent-preset, references/ui-plugin.md): "Do not read another plugin's DOM, stylesheet, or component source to estimate placement;
  // choose a slot that already allocates space." A mark put in by searching the app's rows for their titles took the page's main thread from the start of
  // the application (3.0.0-rc.138 to 3.0.0-rc.140). What a row shows is registered for `sidebar.session.row.leading`, and what its hover card adds for
  // `sidebar.session.row.hover` (src/client/session-status.js): two seats the Sidebar allocates, and no other.
  const files=readdirSync(join(root,'src/client')).filter(name=>name.endsWith('.js'));
  for(const file of files){
    const source=read('src/client/'+file);
    assert.doesNotMatch(source,/MutationObserver/,file+': nothing in the page watches the document for changes');
    assert.doesNotMatch(source,/data-row-key|\[role=["']treeitem["']\]|_title_|previousElementSibling|previousSibling|insertBefore/,file+': nothing is placed by a row\u2019s own structure');
  }
  assert.equal(files.includes('session-agent.js'),false,'the module that painted a row\u2019s mark into the app\u2019s DOM is gone');
  const seats=[...read('src/client/session-status.js').matchAll(/name: '([^']+)'/g)].map(match=>match[1]);
  assert.deepEqual(seats,['sidebar.session.row.leading','sidebar.session.row.hover'],'the row\u2019s mark and status are offered to the leading cell, and the line of its hover card to that card\u2019s seat');
});
test('local dependencies contain no remote adapter or removed YAML runtime',()=>{
 assert.equal(pkg.dependencies['@agentclientprotocol/claude-agent-acp'],undefined);
 assert.equal(pkg.dependencies['@agentclientprotocol/codex-acp'],undefined);
 assert.equal(pkg.dependencies.yaml,undefined);
assert.equal(pkg.dependencies['@agentclientprotocol/sdk'],'2.16.1');
  // Built against one DSH release: the requirement names it as its exact lower bound, and the Host code's DSH peer is that same release.
  assert.equal(pkg.engines.dsh,'^0.4.0-rc.1');
  for (const peer of ['dsh-tools','dsh-session','dsh-client-locale']) assert.equal(pkg.peerDependencies['@deepseek-ai/'+peer],'0.4.0-rc.1');
 assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-client-ui-primitives'],undefined);
});
test('every literal runtime locale key has both Chinese and English text',async()=>{
 const zh=(await import('../src/client/zh.js')).default,en=(await import('../src/client/en.js')).default;
 const missing=[];
 for(const name of readdirSync(join(root,'src/client')).filter(name=>name.endsWith('.js')&&!['zh.js','en.js','settings.js','workspaces.js'].includes(name))){
  const source=read('src/client/'+name);
  for(const match of source.matchAll(/\bt\(['"]((?:acp|agents|common)\.[^'"]+)['"]/g))if(!(match[1] in zh)||!(match[1] in en))missing.push(name+':'+match[1]);
 }
 assert.deepEqual(missing,[]);
});
