import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {refreshRemoteSessionList,refreshRemoteSessionListForTurn,ensureRemoteSessionListed} from '../src/client/session-list-refresh.js';

const fixture=(row,refresh)=>{const calls=[];return{calls,ctx:{sessions:{list:{getSnapshot:()=>({byId:row?{child:row}:{}})},refresh:async()=>{calls.push('refresh');if(refresh)await refresh();}}}};};

test('only a missing or blank copied Session row triggers catalog reconciliation',async()=>{
  const visible=fixture({blank:false},()=>assert.fail('nonblank row must not refresh'));refreshRemoteSessionListForTurn(visible.ctx,'child');assert.deepEqual(visible.calls,[]);
  const blank=fixture({blank:true});refreshRemoteSessionListForTurn(blank.ctx,'child');await Promise.resolve();assert.deepEqual(blank.calls,['refresh']);
  const missing=fixture(null);refreshRemoteSessionListForTurn(missing.ctx,'child');await Promise.resolve();assert.deepEqual(missing.calls,['refresh']);
});

test('copy-list refresh failure is contained and cannot fail an already-created child',async()=>{
  const rejected=fixture(null,()=>{throw Error('offline');});assert.equal(await refreshRemoteSessionList(rejected.ctx),false);assert.deepEqual(rejected.calls,['refresh']);
  const synchronous={sessions:{refresh(){throw Error('not connected');}}};assert.equal(await refreshRemoteSessionList(synchronous),false);
});

test('Client plugin initialization restores persisted copied rows through one public cold-list refresh',()=>{
  const source=readFileSync(new URL('../src/client/index.js',import.meta.url),'utf8'),refresh=source.indexOf('void refreshRemoteSessionList(ctx);'),install=source.indexOf('installSessionCopy(ctx);');
  assert.ok(refresh>=0&&refresh<install,'startup reconciliation runs before copy actions are used');
});

test('catalog admission retries only a successful stale baseline and verifies the child row',async()=>{
  let calls=0;const rows={};const ctx={sessions:{list:{getSnapshot:()=>({byId:rows})},refresh:async()=>{if(++calls===2)rows.child={blank:true};}}};
  assert.equal(await ensureRemoteSessionListed(ctx,'child'),true);assert.equal(calls,2);
  let missingCalls=0;const missing={sessions:{list:{getSnapshot:()=>({byId:{}})},refresh:async()=>{missingCalls++;}}};assert.equal(await ensureRemoteSessionListed(missing,'child'),false);assert.equal(missingCalls,2);
  rows.child={blank:false};calls=0;assert.equal(await ensureRemoteSessionListed(ctx,'child'),true);assert.equal(calls,0);
});

test('catalog admission has a real timeout and does not join the same stalled refresh twice',async()=>{
  let calls=0;const ctx={sessions:{list:{getSnapshot:()=>({byId:{}})},refresh:()=>{calls++;return new Promise(()=>{});}}};
  assert.equal(await ensureRemoteSessionListed(ctx,'child',{timeoutMs:5}),false);assert.equal(calls,1);
});
