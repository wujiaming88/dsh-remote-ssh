import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {heroFacts} from '../src/client/empty-hero-model.js';

// The block a conversation shows while it has no message yet (src/client/empty-hero.js, empty-hero-model.js): what it states is
// worked out by the model from what was settled when the conversation was started and from what its Agent reports, and the
// page draws it in place of the sentence it used to write there.
const read=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
const chat=read('chat.js'),hero=read('empty-hero.js'),css=read('empty-hero.css'),styles=read('styles.css'),entry=read('index.js');
const keys=source=>new Set([...source.matchAll(/^\s*"?([a-z][\w.]*)"?\s*:/gm)].map(match=>match[1]));
const zhKeys=keys(read('zh.js')),enKeys=keys(read('en.js'));
const words={ 'rssh.flow.plan':'Plan · 只读规划','rssh.flow.acceptEdits':'Accept edits · 默认','rssh.flow.bypass':'Bypass · 跳过审批','session.setup.pi.default':'Pi 自主工具策略',
  'session.setup.codex.acceptEdits':'工作区内修改','session.setup.workspace':'远端工作区','rssh.flow.permission':'权限' };
const t=key=>words[key]||key;
const session=(patch={})=>({ sessionId:'dsh-1',remote:true,workspace:{id:'w1',remotePath:'/work/app'},backend:{type:'claude',permission:'acceptEdits'},binding:null,canonicalRemotePath:'/work/app',...patch });
const modes=(currentModeId,availableModes)=>({config:{modes:{currentModeId,availableModes}}});

test('the facts of a conversation without a message are the Agent, its directory and its permission — each from what was settled or reported, and null otherwise',()=>{
  // An Agent that reports its modes: the permission is the mode it says it is in, by the name it gave that mode — the words of the composer's seat.
  assert.deepEqual(heroFacts({backend:session(),state:{...modes('acceptEdits',[{id:'plan',name:'Plan'},{id:'acceptEdits',name:'Accept edits'}]),binding:{permission:'acceptEdits'}}},t),
    { agent:'claude',agentLabel:'Claude Code',mark:'image',remotePath:'/work/app',permissionLabel:'Accept edits' });
  // A mode without a name is named by its id, as the seat names it.
  assert.equal(heroFacts({backend:session(),state:modes('acceptEdits',[{id:'acceptEdits'}])},t).permissionLabel,'acceptEdits');
  // A mode the Agent did not list is not one it says it is in.
  assert.equal(heroFacts({backend:session(),state:modes('acceptEdits',[{id:'plan',name:'Plan'}])},t).permissionLabel,'Accept edits · 默认');
  // An Agent that reports no mode keeps its own policy: named as the start form named the permission the Host says is in effect.
  assert.equal(heroFacts({backend:session({backend:{type:'pi',permission:'default'}}),state:{binding:{permission:'default'},config:{}}},t).permissionLabel,'Pi 自主工具策略');
  // Before the Host has said, the permission chosen when the conversation was started stands in.
  assert.equal(heroFacts({backend:session({backend:{type:'codex',permission:'acceptEdits'}}),state:{}},t).permissionLabel,'工作区内修改');
  // A permission the catalog does not list for that Agent gives no words.
  assert.equal(heroFacts({backend:session(),state:{binding:{permission:'whatever'}}},t).permissionLabel,null);
  assert.equal(heroFacts({backend:session({backend:{type:'claude',permission:'bogus'}}),state:{}},t).permissionLabel,null);
  assert.equal(heroFacts({backend:session(),state:{binding:{permission:null}}},t).permissionLabel,'Accept edits · 默认');
  // What was not reported is not made up: an unknown Agent, a missing directory, nothing at all.
  assert.deepEqual(heroFacts({backend:session({backend:{type:'unknown',permission:'plan'}}),state:{binding:{permission:'plan'}}},t),
    { agent:null,agentLabel:null,mark:'',remotePath:'/work/app',permissionLabel:null });
  assert.equal(heroFacts({backend:session({workspace:null,canonicalRemotePath:null})},t).remotePath,null);
  assert.equal(heroFacts({backend:session({workspace:{id:'w1'},canonicalRemotePath:'/elsewhere'})},t).remotePath,'/elsewhere');
  assert.deepEqual(heroFacts({},t),{ agent:null,agentLabel:null,mark:'',remotePath:null,permissionLabel:null });
  assert.deepEqual(heroFacts(undefined,t),{ agent:null,agentLabel:null,mark:'',remotePath:null,permissionLabel:null });
  // Every Agent of the catalog has a mark, and the block says which kind it is drawn as.
  for(const [agent,mark] of [['claude','image'],['codex','mask'],['pi','mask'],['traecli','mask'],['hermes','image']]) assert.equal(heroFacts({backend:session({backend:{type:agent}})},t).mark,mark,agent);
});

test('the block draws only what is known, in the app\u2019s hero shape: the Agent\u2019s mark and name as the headline, the directory and the permission as chips',()=>{
  for(const source of [hero,chat,entry])parse(source,{sourceType:'module',ecmaVersion:'latest'});
  // The page draws the block where it wrote the sentence before, in the same state — nothing visible yet, nothing running, nothing waiting, connected — and
  // not for a Session that has ended, which runs nothing.
  assert.match(chat,/!hasVisibleContent&&!state\.running&&!waiting&&state\.connected&&!remoteStatus\.closed\?h\(EmptyHero,\{backend,state\}\):null/);
  assert.doesNotMatch(chat,/emptyHint|ra-acp-empty-state/,'the sentence 「发送消息，或从命令面板…」 and its element are gone');
  assert.ok(!zhKeys.has('acp.emptyHint')&&!enKeys.has('acp.emptyHint'),'in both languages');
  assert.doesNotMatch(styles,/ra-acp-empty-state/);
  assert.match(entry,/import emptyHeroCss from '\.\/empty-hero\.css';\n/);
  assert.match(entry,/approvalCardCss \+ "\\n" \+ workspaceEditCss \+ "\\n" \+ questionCardCss \+ "\\n" \+ emptyHeroCss \+ "\\n" \+ queueCss/,'the sheet is installed with the others');
  // Nothing the Agent did not report is drawn: no model, no suggested prompts, no slogan, no badge of the app's release.
  assert.doesNotMatch(hero,/suggestions|resolvedModel|hero\.headline|hero\.preview|brand\.mark/);

  const executable=hero.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
  // The block drawn with a stand-in for React's element maker: a component is drawn at once, as React draws it, and each element is kept with its text.
  const text=node=>typeof node==='string'?node:Array.isArray(node)?node.map(text).join(''):typeof node?.text==='string'?node.text:'';
  const drawn=[],called=[];
  const h=(type,props,...children)=>{ if(typeof type==='function'){called.push([type,props]);return type({...props,children});}
    const node={type,props:{...props,children},text:text(children)};drawn.push(node);return node; };
  const NativeIcon=props=>h('svg',props),AgentMark=props=>h('mark',props);
  const EmptyHero=new Function('h','useT','NativeIcon','AgentMark','heroFacts',`${executable};return EmptyHero;`)(h,()=>t,NativeIcon,AgentMark,(value,words)=>heroFacts(value,words));
  const chips=()=>drawn.filter(item=>item.props?.['data-hero']);
  const count=Component=>called.filter(([type])=>type===Component).length;
  // Every fact known: the Agent's mark and its name as the headline; the directory and the permission as two chips.
  let block=EmptyHero({backend:session(),state:modes('acceptEdits',[{id:'acceptEdits',name:'Accept edits'}])});
  assert.equal(block.props.className,'rssh-hero');assert.equal(block.props['data-empty-hero'],'');
  let [headline,row]=block.props.children;
  assert.equal(headline.props.className,'rssh-hero-headline');assert.equal(headline.text,'Claude Code');
  assert.deepEqual(headline.props.children.map(node=>node.props.className),['rssh-hero-mark','rssh-hero-title']);
  assert.equal(count(AgentMark),1,'the Agent\u2019s own mark, once');assert.equal(headline.props.children[0].props.children[0].props.agent,'claude');
  assert.equal(row.props.className,'rssh-hero-row');
  assert.deepEqual(chips().map(node=>node.props['data-hero']),['workspace','permission']);
  assert.deepEqual(chips().map(node=>node.text),['/work/app','Accept edits']);
  assert.deepEqual(chips().map(node=>node.props.className),['rssh-hero-chip','rssh-hero-chip']);
  assert.deepEqual(chips().map(node=>node.props.role),['group','group']);
  assert.deepEqual(chips().map(node=>node.props['aria-label']),['远端工作区: /work/app','权限: Accept edits']);
  assert.deepEqual(chips().map(node=>node.props.title),['/work/app','Accept edits']);
  assert.deepEqual(chips().map(node=>[node.props.children[0].type,node.props.children[0].props.name,node.props.children[0].props.size]),[['svg','folder-open',16],['svg','permission',16]]);
  assert.deepEqual(chips().map(node=>node.props.children[1].props.className),['rssh-hero-chipLabel','rssh-hero-chipLabel']);
  // Nothing known draws nothing at all.
  drawn.length=0;called.length=0;
  assert.equal(EmptyHero({backend:{},state:{}}),null);assert.equal(drawn.length,0);assert.equal(called.length,0);
  // A fact that is not known is left out: the directory, the permission, and the row when neither is known.
  drawn.length=0;
  block=EmptyHero({backend:session({workspace:null,canonicalRemotePath:null}),state:modes('bypass',[{id:'bypass',name:'Bypass'}])});
  assert.deepEqual(block.props.children[1].props.children.filter(Boolean).map(node=>node.props['data-hero']),['permission']);
  assert.deepEqual(chips().map(node=>node.props['data-hero']),['permission']);assert.equal(chips()[0].text,'Bypass');
  block=EmptyHero({backend:session({workspace:null,canonicalRemotePath:null,backend:{type:'claude',permission:'nope'}}),state:{}});
  assert.equal(block.props.children[1],null);assert.equal(block.props.children[0].text,'Claude Code');
  // No Agent known: no headline and no mark; the directory still stands.
  drawn.length=0;called.length=0;
  block=EmptyHero({backend:session({backend:{type:'unknown',permission:'plan'}}),state:{binding:{permission:'plan'}}});
  assert.equal(block.props.children[0],null);assert.equal(count(AgentMark),0);
  assert.deepEqual(chips().map(node=>node.props['data-hero']),['workspace']);
});

test('the empty hero is centred in the transcript: the source headline metrics, a quieter centred fact row, and a restored auto top margin',()=>{
  // DSH 0.3.0-rc.1 HeroShell.module.css .headline: 26px/32px at weight 500, 10px between the mark and the title, 12px once they wrap; the mark 34px.
  // HeroShell.module.css .workspace / AgentPresetSeat.module.css .seat: 4px, 28px high, 0 8px, 13px/20px, 360px and 240px at most; a label that gives way with an ellipsis.
  // ADAPTATION (rc.182): the read-only row sits centred under the centred headline, wraps on a narrow window, is secondary at 400 with tertiary glyphs,
  // and the hero's auto top margin is restored when it is the first child — styles.css clears every first child's top margin, which used to pin it to the top.
  const rule=(selector)=>css.match(new RegExp('\\n'+selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+' \\{([^}]*)\\}'))?.[1]||'';
  for(const item of ['font-size: 26px;','line-height: 32px;','font-weight: 500;','column-gap: 10px;','row-gap: 12px;','padding: 0 24px;','justify-content: center;','color: var(--dsw-alias-label-primary);'])
    assert.ok(rule('.rssh-hero-headline').includes(item),item);
  assert.match(rule('.rssh-hero-mark > .rssh-agent-mark'),/width: 34px;\s*height: 34px;/);
  assert.ok(rule('.rssh-hero').includes('gap: 8px;'));
  assert.match(rule('.rssh-hero'), /margin: auto calc\(/);
  assert.match(rule('.rssh-transcript-column > .rssh-hero:first-child'), /margin-top: auto;/, 'the first-child auto margin is restored above the generic reset');
  for(const item of ['flex-wrap: wrap;','justify-content: center;','gap: 4px 12px;','margin-top: 4px;','padding: 0 8px;'])assert.ok(rule('.rssh-hero-row').includes(item),item);
  for(const item of ['gap: 4px;','max-width: min(100%, 360px);','min-height: 28px;','padding: 0 8px;','font-size: 13px;','line-height: 20px;','font-weight: 400;','white-space: nowrap;','color: var(--dsw-alias-label-secondary);'])
    assert.ok(rule('.rssh-hero-chip').includes(item),item);
  assert.match(rule(".rssh-hero-chip[data-hero='permission']"),/max-width: min\(100%, 240px\);/);
  assert.match(rule('.rssh-hero-chipLabel'),/min-width: 0;\s*overflow: hidden;\s*text-overflow: ellipsis;\s*white-space: nowrap;/);
  assert.match(rule('.rssh-hero-chip > svg'),/flex: none;\s*color: var\(--dsw-alias-label-tertiary\);/);
  // The chips are not controls: no hover fill, no pointer, no chevron, in any rule.
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g,''),/hover|cursor|chevron|background/);
  for(const [file,sha] of [['HeroShell.module.css','ffdbd0005ff295ce8d1e0ac586e52cd796fdbf239284d8937242e269ee95e528'],['ConversationRoot.module.css','6cb7ba6f9a2abfd616561708c2a0fdffb07961d81a649e6bd33aef8494350674'],['AgentPresetSeat.module.css','f682bfaeb6fb7de202ae160b4581981dff7ad5c01def8adc341aa389723d6a64']])
    assert.ok(css.includes(file)&&css.includes(sha),file+' with its SHA-256');
  assert.match(css,/ADAPTED FROM: DSH 0\.3\.0-rc\.1/);
  assert.match(hero,/COPY: DSH 0\.3\.0-rc\.1 dsh-client-ui-conversation\/src\/client\/skeleton\/EmptyHero\.tsx/);
  assert.match(hero,/ConversationContent\.tsx:135-160/);
});
