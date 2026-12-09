import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';

const directory=new URL('../src/client/',import.meta.url);

// What a registration hands to the app: the component that follows its options.
const entryOf=(source,start)=>{
  let index=source.indexOf('{',start),depth=0;
  for(;;index+=1){const char=source[index];if(char==='{')depth+=1;else if(char==='}'&&(depth-=1)===0)break;}
  const end=source.indexOf(')',index);
  return source.slice(index+1,end).replace(/^[,\s]+/,'').trim();
};

test('every page or panel the plugin hands to the app is drawn through the guard',()=>{
  // The app drops an entry that throws while it is drawn and draws its own in its place, without telling the page.
  // Measured on 2026-12-08: one failing image cost the plugin every remote conversation opened afterwards.
  const entries=[];
  for(const file of readdirSync(directory).filter(name=>name.endsWith('.js'))){
    const source=readFileSync(new URL(file,directory),'utf8');
    for(const match of source.matchAll(/slots\.register\(\{/g))entries.push([file,entryOf(source,match.index+match.length-1)]);
  }
  assert.ok(entries.length>=10,'the entries this plugin hands to the app are found: '+entries.map(([file])=>file).join(', '));
  for(const [file,entry] of entries)assert.ok(entry.startsWith('guarded(')||entry==='ConversationEntry',`${file} hands the app an unguarded entry: ${entry}`);
});

test('each item of a conversation is drawn through the guard, and the conversation gives its page up honestly when the rest fails',()=>{
  const transcript=readFileSync(new URL('transcript.js',directory),'utf8');
  assert.match(transcript,/return guardItems&&element&&element\.key!==undefined&&element\.key!==null\?h\(Guard,\{key:element\.key\},element\):element;/);
  const chat=readFileSync(new URL('chat.js',directory),'utf8');
  assert.match(chat,/h\(Transcript,\{guardItems:true,/,'the conversation page has each of its items guarded');
  assert.match(transcript,/function TranscriptView\([\s\S]*?guardItems=false/,'the side chat keeps its own, retryable guard of the whole view');
  const entry=readFileSync(new URL('index.js',directory),'utf8');
  assert.match(entry,/const ConversationEntry = guarded\(RemoteConversation, \(error, props\) => \{/);
  assert.match(entry,/props\.viewCrashed\?\.\(props\.sessionId\);/);
  assert.match(entry,/viewCrashed: \(\) => \{ const dispose = disposeMain; disposeMain = null; try \{ dispose\?\.\(\); \} catch \{\} \}/,'a failed page is given up, so the next conversation is registered afresh');
});
