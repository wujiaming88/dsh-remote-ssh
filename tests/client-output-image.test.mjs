import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { transform } from 'esbuild';
import { runInThisContext } from 'node:vm';
import { markdownImageAlt, outputImageSource, outputImageFilename } from '../src/client/output-image-model.js';
import { downloadOriginalImage } from '../src/client/output-image-download.js';
import { inlineTokens } from '../src/client/ui-pure.js';
import { createNativeTextControls } from '../src/client/native-text-controls.js';

const componentUrl = new URL('../src/client/output-image.js', import.meta.url);
const source = readFileSync(componentUrl, 'utf8');
const css = readFileSync(new URL('../src/client/output-image.css', import.meta.url), 'utf8');
parse(source, { ecmaVersion: 'latest', sourceType: 'module' });

// Execute the real component while replacing only the Host-provided React/UI
// boundary. Blank module syntax preserves source offsets for V8 line coverage.
const createElement = (type, props, ...children) => ({type, props: {...props,
  ...(children.length ? {children: children.length === 1 ? children[0] : children} : {})}});
Object.assign(globalThis, {h: createElement, ui: {Modal: 'Modal'}, NativeIcon: 'NativeIcon', outputImageSource, outputImageFilename});
let downloadImplementation;
globalThis.downloadOriginalImage = (...args) => downloadImplementation(...args);
function imageNodes(root, predicate, found = []) {
  if (Array.isArray(root)) { for (const value of root) imageNodes(value, predicate, found); return found; }
  if (!root || typeof root !== 'object') return found;
  if (predicate(root)) found.push(root);
  imageNodes(root.props?.actions, predicate, found);
  imageNodes(root.props?.children, predicate, found);
  return found;
}
function imageNode(root, predicate) {
  const found = imageNodes(root, predicate); assert.equal(found.length, 1); return found[0];
}
const byClass = (root, className) => imageNode(root, node => node.props?.className?.split(' ').includes(className));
const executable = source.replace(/^import .*;$/gm, row => ' '.repeat(row.length)).replace(/^export /gm, '       ') + '\nOutputImage;';
const OutputImageComponent = runInThisContext(executable, {filename: componentUrl.href});
function outputImageHarness() {
  const states = [], refs = []; let stateIndex = 0, refIndex = 0, cleanup;
  const React = {Fragment: 'Fragment', useMemo: factory => factory(),
    useState(initial) { const index = stateIndex++; if (!(index in states)) states[index] = initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }]; },
    useRef(initial) { const index = refIndex++; if (!(index in refs)) refs[index] = {current: initial}; return refs[index]; },
    useEffect(effect) { if (!cleanup) cleanup = effect(); },
  };
  const props = {href: 'https://example.com/chart.png', alt: 'Chart', request, t: key => key};
  return {states, render(patch = {}) { globalThis.React = React; stateIndex = 0; refIndex = 0;
    return OutputImageComponent({...props, ...patch}); }, unmount() { cleanup?.(); }};
}

const request = {
  id: 'acp:1',
  dshSessionId: 'session-1',
  turnId: 'turn-1',
  generation: 'generation-a',
  fromSeq: 3,
  throughSeq: 9,
  sourceSessionId: 'source-session',
};

test('OutputImage executes preview zoom, media retry and close state transitions',()=>{
  const harness=outputImageHarness();let tree=harness.render();
  byClass(tree,'rssh-output-image-thumb').props.onClick();tree=harness.render();
  const modal=()=>imageNode(tree,node=>node.type==='Modal');
  const action=label=>imageNode(modal().props.actions,node=>node.props?.['aria-label']===label);
  action('acp.zoomIn').props.onClick();tree=harness.render();
  let stage=byClass(tree,'rssh-output-image-stage'),image=byClass(tree,'rssh-output-image-stage-img');
  assert.equal(stage.props['data-zoomed'],'true');assert.equal(image.props.style.transformOrigin,'0 0');
  action('acp.resetZoom').props.onClick();tree=harness.render();
  image=byClass(tree,'rssh-output-image-stage-img');assert.equal(image.props.style.transformOrigin,'50% 50%');
  action('acp.zoomOut').props.onClick();tree=harness.render();assert.equal(action('acp.zoomOut').props.disabled,true);
  for(let index=0;index<7;index++){action('acp.zoomIn').props.onClick();tree=harness.render();}
  assert.equal(action('acp.zoomIn').props.disabled,true);
  byClass(tree,'rssh-output-image-stage-img').props.onError();tree=harness.render();
  byClass(tree,'rssh-output-image-stage-error').props.onClick();tree=harness.render();
  byClass(tree,'rssh-output-image-stage-img').props.onLoad();tree=harness.render();
  assert.equal(byClass(tree,'rssh-output-image-stage-img').props['data-loaded'],'');
  modal().props.onClose();tree=harness.render();assert.equal(imageNodes(tree,node=>node.type==='Modal').length,0);
  byClass(tree,'rssh-output-image-thumb-img').props.onError();tree=harness.render();
  byClass(tree,'rssh-output-image-thumb-error').props.onClick();tree=harness.render();
  assert.ok(byClass(tree,'rssh-output-image-thumb-img'));
  tree=harness.render({href:'file:///private/chart.png'});
  assert.ok(byClass(tree,'rssh-output-image-unavailable'));
});

test('OutputImage serializes downloads, exposes retryable errors and ignores late unmounted completion',async()=>{
  const harness=outputImageHarness();let tree=harness.render();
  byClass(tree,'rssh-output-image-thumb').props.onClick();tree=harness.render();
  const button=()=>byClass(tree,'rssh-output-image-download');
  let calls=0,resolveDownload;downloadImplementation=()=>{calls++;return new Promise(resolve=>{resolveDownload=resolve;});};
  const pending=button().props.onClick();await button().props.onClick();assert.equal(calls,1);
  tree=harness.render();assert.equal(button().props['data-state'],'loading');
  assert.equal(button().props.disabled,true);assert.equal(button().props['aria-busy'],true);
  assert.ok(imageNode(button(),node=>node.props?.role==='status'));
  resolveDownload(new Blob(['original']));await pending;tree=harness.render();assert.equal(button().props['data-state'],'idle');
  downloadImplementation=async()=>{throw new Error('CORS denied');};await button().props.onClick();tree=harness.render();
  assert.equal(button().props['data-state'],'error');assert.ok(imageNode(button(),node=>node.props?.role==='alert'));
  downloadImplementation=async()=>new Blob(['original']);await button().props.onClick();tree=harness.render();
  assert.equal(button().props['data-state'],'idle');
  downloadImplementation=()=>new Promise(resolve=>{resolveDownload=resolve;});const late=button().props.onClick();
  tree=harness.render();const before=harness.states.slice();harness.unmount();resolveDownload(new Blob(['late']));await late;
  assert.deepEqual(harness.states,before);
});

test('markdownImageAlt flattens nested inline tokens and falls back to empty text', () => {
  assert.equal(markdownImageAlt({ children: [{ type: 'text', text: '授权二维码' }] }), '授权二维码');
  assert.equal(markdownImageAlt({ children: [
    { type: 'text', text: 'a' },
    { type: 'em', children: [{ type: 'text', text: 'b' }] },
    { type: 'strong', children: [{ type: 'code', text: 'c' }, { type: 'text', text: 'd' }] },
  ] }), 'abcd');
  assert.equal(markdownImageAlt({ children: [] }), '');
  assert.equal(markdownImageAlt({}), '');
  assert.equal(markdownImageAlt(null), '');
  assert.equal(markdownImageAlt(undefined), '');
});

test('markdownImageAlt agrees with the safe parser for a real image token', () => {
  const [token] = inlineTokens('![授权二维码](/tmp/lark-auth-qr.png)');
  assert.equal(token.image, true);
  assert.equal(token.href, '/tmp/lark-auth-qr.png');
  assert.equal(markdownImageAlt(token), '授权二维码');
});

test('download filenames use the original path without query data or unsafe characters',()=>{
 assert.equal(outputImageFilename('/tmp/lark-auth-qr.png'),'lark-auth-qr.png');
 assert.equal(outputImageFilename('https://example.com/a%20b.webp?token=secret#frag','fallback'),'a b.webp');
 assert.equal(outputImageFilename('/tmp/','迁移/全景图'),'迁移-全景图');
 assert.equal(outputImageFilename('https://example.com/'),'image');
 assert.equal(outputImageFilename('/tmp/chart#1.png'),'chart#1.png');
 assert.equal(outputImageFilename('/tmp/chart?v2.png'),'chart-v2.png');
 assert.equal(outputImageFilename('/tmp/report%20final.png'),'report%20final.png');
 assert.equal(outputImageFilename(`/tmp/${'a'.repeat(159)}.png`),'a'.repeat(159));
});
test('original-image downloads preserve bytes, scope credentials and object URL lifecycle',async()=>{
  for(const [kind,src,credentials] of [
    ['remote','https://example.com/chart.png?token=secret','omit'],
    ['local','/api/output-image?id=scoped','same-origin'],
  ]){
    const bytes=new Uint8Array([0,137,80,78,71]),blob=new Blob([bytes]);
    const calls=[],revoked=[],scheduled=[];
    const body={children:new Set(),appendChild(anchor){this.children.add(anchor);}};
    const anchor={click(){calls.push('click');},remove(){body.children.delete(anchor);}};
    const document={body,createElement(tag){assert.equal(tag,'a');return anchor;}};
    const url={createObjectURL(value){assert.equal(value,blob);return 'blob:download';},revokeObjectURL(value){revoked.push(value);}};
    const result=await downloadOriginalImage({kind,src},'chart.png',{
      fetch:async(value,options)=>{calls.push([value,options]);return {ok:true,blob:async()=>blob};},
      document,url,schedule:callback=>scheduled.push(callback),
    });
    assert.equal(result,blob);assert.deepEqual(new Uint8Array(await result.arrayBuffer()),bytes);
    assert.deepEqual(calls,[[src,{credentials}],'click']);
    assert.equal(anchor.href,'blob:download');assert.equal(anchor.download,'chart.png');
    assert.equal(anchor.hidden,true);assert.equal(anchor.target,undefined);assert.equal(body.children.size,0);
    assert.deepEqual(revoked,[]);assert.equal(scheduled.length,1);scheduled[0]();assert.deepEqual(revoked,['blob:download']);
  }
});
test('download failures stay explicit and never substitute opening the original URL',async()=>{
  let created=0;
  const url={createObjectURL(){created++;return 'blob:unused';},revokeObjectURL(){}};
  await assert.rejects(downloadOriginalImage(null,'x'),/source unavailable/);
  await assert.rejects(downloadOriginalImage({kind:'remote',src:'https://example.com/a.png'},'x',{fetch:null}),/unavailable/);
  await assert.rejects(downloadOriginalImage({kind:'remote',src:'https://example.com/a.png'},'x',{fetch:async()=>{throw new Error('CORS');},url}),/CORS/);
  await assert.rejects(downloadOriginalImage({kind:'remote',src:'https://example.com/a.png'},'x',{fetch:async()=>({ok:false}),url}),/failed/);
  await assert.rejects(downloadOriginalImage({kind:'local',src:'/scoped'},'x',{fetch:async()=>({ok:true,blob:async()=>new Blob(['x'])}),document:null,url}),/saving unavailable/);
  assert.equal(created,0);
});
test('object URLs are revoked even if the browser cannot start the download',async()=>{
  let removed=false,revoked='',scheduled;
  const anchor={click(){throw new Error('blocked');},remove(){removed=true;}};
  await assert.rejects(downloadOriginalImage({kind:'local',src:'/scoped'},'x',{
    fetch:async()=>({ok:true,blob:async()=>new Blob(['x'])}),
    document:{body:{appendChild(){}},createElement:()=>anchor},
    url:{createObjectURL:()=>'blob:download',revokeObjectURL:value=>{revoked=value;}},
    schedule:callback=>{scheduled=callback;},
  }),/blocked/);
  assert.equal(removed,true);assert.equal(revoked,'');scheduled();assert.equal(revoked,'blob:download');
});
test('outputImageSource classifies plain http(s) as remote without rewriting the href', () => {
  assert.deepEqual(outputImageSource(request, 'https://example.com/a.png'), { kind: 'remote', src: 'https://example.com/a.png' });
  assert.deepEqual(outputImageSource(request, 'http://example.com/a.png'), { kind: 'remote', src: 'http://example.com/a.png' });
  const signed = 'https://example.com/a.png?token=abc&sig=d%2Fe%3D#frag';
  assert.deepEqual(outputImageSource(request, signed), { kind: 'remote', src: signed });
  // request is irrelevant for remote classification.
  assert.deepEqual(outputImageSource(null, 'https://example.com/a.png'), { kind: 'remote', src: 'https://example.com/a.png' });
});

test('outputImageSource refuses every non-http(s) scheme and protocol-relative URL', () => {
  for (const href of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'blob:https://example.com/uuid',
    'mailto:a@b.example',
    '//example.com/a.png',
    '',
    '   ',
  ]) {
    assert.equal(outputImageSource(request, href), null, href);
  }
  // A malformed http(s) value that safeHref rejects is also refused.
  assert.equal(outputImageSource(request, 'https://example.com/a b.png'), null);
});

test('outputImageSource builds a scoped local URL with verbatim query fields', () => {
  const result = outputImageSource(request, '/tmp/lark-auth-qr.png');
  assert.equal(result.kind, 'local');
  const url = new URL(result.src, 'http://localhost');
  assert.equal(url.origin, 'http://localhost');
  assert.equal(url.pathname, '/remote-ssh/v3/output-image');
  assert.equal(url.searchParams.get('id'), 'acp:1');
  assert.equal(url.searchParams.get('dshSessionId'), 'session-1');
  assert.equal(url.searchParams.get('turnId'), 'turn-1');
  assert.equal(url.searchParams.get('generation'), 'generation-a');
  assert.equal(url.searchParams.get('fromSeq'), '3');
  assert.equal(url.searchParams.get('throughSeq'), '9');
  assert.equal(url.searchParams.get('sourceSessionId'), 'source-session');
  assert.equal(url.searchParams.get('href'), '/tmp/lark-auth-qr.png');
});

test('local source keeps href and every request field intact through URL encoding', () => {
  const tricky = {
    ...request,
    id: '../?id=other&x=1',
    dshSessionId: 's&1',
    turnId: 'turn=1&a',
    generation: 'g/x?',
    sourceSessionId: 'src source',
  };
  const href = '/tmp/lark auth/qr?.png#frag';
  const url = new URL(outputImageSource(tricky, href).src, 'http://localhost');
  assert.equal(url.searchParams.get('id'), tricky.id);
  assert.equal(url.searchParams.get('dshSessionId'), tricky.dshSessionId);
  assert.equal(url.searchParams.get('turnId'), tricky.turnId);
  assert.equal(url.searchParams.get('generation'), tricky.generation);
  assert.equal(url.searchParams.get('sourceSessionId'), tricky.sourceSessionId);
  assert.equal(url.searchParams.get('href'), href);
});

test('local source requires a usable session request and accepts relative paths', () => {
  assert.equal(outputImageSource(null, '/tmp/a.png'), null);
  assert.equal(outputImageSource({}, '/tmp/a.png'), null);
  assert.equal(outputImageSource({ id: 'acp:1' }, '/tmp/a.png'), null);
  assert.equal(outputImageSource({ dshSessionId: 's1' }, '/tmp/a.png'), null);
  assert.equal(outputImageSource({ id: 'acp:1', dshSessionId: 's1' }, './a.png').kind, 'local');
  assert.equal(outputImageSource({ id: 'acp:1', dshSessionId: 's1' }, '../a.png').kind, 'local');
});

test('MarkdownText sends the actual image token to the scoped renderer instead of creating a link', () => {
  const React={
    Fragment:'fragment',
    useMemo:factory=>factory(),
    createElement:(type,props,...children)=>({type,props:{...(props||{}),children}}),
  };
  const {MarkdownText}=createNativeTextControls(React,{Button:'button',Icon:'icon',CopyButton:'copy'});
  let rendered;
  const tree=MarkdownText({text:'![授权二维码](/tmp/lark-auth-qr.png)',labels:{},renderImage:(token,index)=>{
    rendered={token,index};return {type:'output-image',props:{href:token.href}};
  }});
  assert.equal(rendered.token.image,true);assert.equal(rendered.token.href,'/tmp/lark-auth-qr.png');assert.equal(rendered.index,0);
  assert.equal(JSON.stringify(tree).includes('"type":"a"'),false);
  assert.equal(JSON.stringify(tree).includes('output-image'),true);
});

test('transcript and Host wiring carry the current message proof to the scoped output-image route', () => {
  const transcript=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
  // The proof is handed to the body of the reply (src/client/native-body.js), which gives it to the plugin's own image where the
  // plugin's own renderer draws, and builds the app's component the same address where the app's draws.
  const body=readFileSync(new URL('../src/client/native-body.js',import.meta.url),'utf8');
  const host=readFileSync(new URL('../lib/index.js',import.meta.url),'utf8');
  assert.match(transcript,/fromSeq:item\.seq,throughSeq:item\.lastSeq\|\|item\.seq/);
  assert.match(transcript,/sourceSessionId:item\.sessionId/);
  assert.match(transcript,/body:h\(MarkdownBody,\{text:item\.text,labels:labels\.markdown,streaming,imageRequest,reported,openFile,t\}\),/);
  assert.match(body,/renderImage: \(token, index\) => h\(Image, \{key: `\$\{index\}:\$\{token\.href\}`, href: token\.href, alt: markdownImageAlt\(token\), title: token\.title, request: imageRequest, t\}\)/);
  assert.match(body,/const source = outputImageSource\(imageRequest, value\); return source \? absolute\(source\.src\) : undefined;/);
  assert.match(body,/Image: OutputImage, Mention: PathMention, primitives: uiPrimitives/);
  // The image store shares bytes through the Host's cache (lib/image-cache.js); the read itself is the ssh executor's raw stream.
  assert.match(host,/createOutputImages\(\{ record, runtime, configuration, ssh, cache: imageCache \}\)/);
  assert.match(host,/HTTP_BASE \+ '\/output-image'/);
  // The read is timed for the Host's latency report (lib/latency-metrics.js) and otherwise the store's own.
  assert.match(host,/outputImageHandler\(\{ authorize, images: \{ read: \(args, signal\) => timedImageRead\(host\.outputImages, args, signal\) \} \}\)/);
});

test('OutputImage keeps the thumbnail non-navigating and exposes one explicit original-image download', () => {
  assert.match(source, /ui\.Modal/);
  assert.match(source, /outputImageSource\(request, href\)/);
  assert.match(source, /\[href, request\?\.id, request\?\.generation\]/);
  assert.doesNotMatch(source, /\[request, href\]/);
  assert.match(source, /src: source\.src/);
  assert.match(source, /onError/);
  assert.match(source, /retryThumb/);
  assert.match(source, /retryPreview/);
  assert.match(source, /acp\.imagePreviewUnavailable/);
  assert.match(source, /acp\.imagePreviewLoading/);
  assert.match(source, /previewState !== 'ready'/);
  assert.match(source, /setZoom/);
  assert.match(source, /acp\.zoomIn/);
  assert.match(source, /acp\.zoomOut/);
  assert.match(source, /acp\.resetZoom/);
  assert.match(source, /actions: toolbar/);
  assert.match(source, /downloadOriginalImage\(source, filename\)/);
  assert.match(source, /downloadBusy\.current/);
  assert.match(source, /acp\.downloadingImage/);
  assert.match(source, /acp\.downloadImageFailed/);
  assert.match(source, /name: 'download'/);
  assert.match(source, /'data-zoomed': zoom > 1/);
  assert.match(source, /transformOrigin: zoom > 1 \? '0 0' : '50% 50%'/);
  assert.doesNotMatch(source, /h\('a',|target:\s*['"]_blank|<a\b/);
  assert.doesNotMatch(source, /onKeyDown|key\s*===?\s*['"]Escape|addEventListener\(['"]keydown/);
  assert.doesNotMatch(source, /window\.|document\.|dangerouslySetInnerHTML|innerHTML/);
});

test('output image stylesheet is valid, prefixed and uses only copied native tokens', async () => {
  assert.match(css, /\.rssh-output-image-thumb/);
  assert.match(css, /\.rssh-output-image-modal/);
  assert.match(css, /\.rssh-output-image-stage/);
  assert.match(css, /\.rssh-output-image-toolbar/);
  assert.match(css, /\.rssh-output-image-unavailable/);
  assert.doesNotMatch(css, /\._\w|#[0-9a-f]{3,8}\b|rgba?\(/i);
  for (const token of css.matchAll(/var\((--[\w-]+)/g)) {
    assert.match(token[1], /^(?:--dsw-|--ds-)/);
  }
  assert.equal((await transform(css, { loader: 'css' })).warnings.length, 0);
});
