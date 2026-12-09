import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';
import { createAttachmentPreview, imageAttachmentModel, safeImagePreviewURL } from '../src/client/attachments-model.js';
import { singleImageFit } from '../src/client/native-attachment-model.js';
import { createSentImageLoader } from '../src/client/sent-image-loader.js';
import { sentImagePreview } from '../src/client/sent-attachments-model.js';

const createElement = (type, props, ...children) => ({ type, props: { ...props, ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) } });
Object.assign(globalThis, { h: createElement, ui: { Modal: 'Modal' }, NativeIcon: 'NativeIcon', safeImagePreviewURL, singleImageFit, sentImagePreview, Guard: 'Guard' });
function component(file, name) {
  const url = new URL('../src/client/' + file, import.meta.url);
  const source = readFileSync(url, 'utf8');
  const executable = source.replace(/^import .*;$/gm, row => ' '.repeat(row.length)).replace(/^export /gm, '       ') + `\n${name};`;
  return runInThisContext(executable, { filename: url.href });
}
const ImagePreviewModal = component('attachments.js', 'ImagePreviewModal');
const NativeMessageImage = component('native-attachment-view.js', 'NativeMessageImage');
const SentImage = component('sent-attachments.js', 'SentImage');
function children(tree) { const value = tree.props?.children; return Array.isArray(value) ? value : [value]; }
function hookRuntime() {
  const states = [], effects = []; let stateIndex = 0, effectIndex = 0, pending = [];
  const React = {
    Fragment: 'Fragment',
    useState(initial) {
      const index = stateIndex++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useEffect(effect, deps) {
      const index = effectIndex++, previous = effects[index];
      const changed = !previous || !deps || !previous.deps || deps.length !== previous.deps.length || deps.some((value, i) => !Object.is(value, previous.deps[i]));
      if (!changed) return;
      previous?.cleanup?.();
      const record = { deps, cleanup: null }; effects[index] = record;
      pending.push({ record, setup: () => { record.cleanup = effect() || null; } });
    },
  };
  return {
    states,
    render(component, props) { globalThis.React = React; stateIndex = 0; effectIndex = 0; pending = []; return component(props); },
    async flush(strict = false) {
      for (const item of pending) { item.setup(); if (strict) { item.record.cleanup?.(); item.setup(); } }
      pending = []; await new Promise(resolve => setImmediate(resolve));
    },
    unmount() { for (const effect of effects) effect?.cleanup?.(); },
  };
}
const pngData = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
function ownedPreview(url, revoked) {
  return createAttachmentPreview(imageAttachmentModel({ type: 'image', mimeType: 'image/png', data: pngData }), {
    createURL: () => url, revokeURL: value => revoked.push(value),
  });
}
function deferred() { let resolve; const promise = new Promise(value => { resolve = value; }); return { promise, resolve }; }
const defaultSrc = '/remote-ssh/v3/message-image?id=a&dshSessionId=s&turnId=t&index=0';
const propsFor = (load, src = defaultSrc) => ({ name: 'image.png', variant: 'single', t: key => key, load, presentation: { status: 'available', src } });

test('thumbnail and Lightbox share the Session URL; retry invalidates and Session disposal releases', async () => {
  const calls = [], revoked = []; let serial = 0;
  const load = createSentImageLoader({ load: async source => { calls.push(source); return ownedPreview(`blob:sent-${++serial}`, revoked); } });
  const runtime = hookRuntime(), modalRuntime = hookRuntime(), props = propsFor(load);
  let tree = runtime.render(SentImage, props); await runtime.flush(); tree = runtime.render(SentImage, props);
  assert.equal(calls.length, 1);
  let thumbnail = NativeMessageImage(children(tree)[0].props), thumbnailImage = thumbnail.props.children;
  assert.equal(thumbnailImage.props.src, 'blob:sent-1');
  thumbnailImage.props.onLoad({ currentTarget: { naturalWidth: 1, naturalHeight: 1 } });
  thumbnail.props.onClick(); tree = runtime.render(SentImage, props);
  const modal = children(tree)[1]; assert.equal(modal.props.src, 'blob:sent-1'); assert.equal(calls.length, 1);
  const modalTree = modalRuntime.render(ImagePreviewModal, modal.props);
  assert.equal(modalTree.props.children.props.children.props.src, 'blob:sent-1');
  modal.props.onClose(); tree = runtime.render(SentImage, props);
  thumbnail = NativeMessageImage(children(tree)[0].props); thumbnail.props.onClick(); tree = runtime.render(SentImage, props);
  const reopened = children(tree)[1]; assert.equal(reopened.props.src, 'blob:sent-1'); assert.equal(calls.length, 1);
  reopened.props.onClose(); thumbnailImage.props.onError(); tree = runtime.render(SentImage, props);
  thumbnail = NativeMessageImage(children(tree)[0].props); thumbnail.props.onClick();
  tree = runtime.render(SentImage, props); await runtime.flush(); tree = runtime.render(SentImage, props);
  assert.equal(calls.length, 2); assert.deepEqual(revoked, ['blob:sent-1']);
  thumbnail = NativeMessageImage(children(tree)[0].props); assert.equal(thumbnail.props.children.props.src, 'blob:sent-2');
  runtime.unmount(); modalRuntime.unmount(); assert.deepEqual(revoked, ['blob:sent-1']);
  load.dispose(); assert.deepEqual(revoked, ['blob:sent-1', 'blob:sent-2']);
});

test('StrictMode replay single-flights the Session read and never revokes on view cleanup', async () => {
  const pending = deferred(), calls = [], revoked = [];
  const load = createSentImageLoader({ load: source => { calls.push(source); return pending.promise; } });
  const runtime = hookRuntime(), props = propsFor(load);
  let tree = runtime.render(SentImage, props); await runtime.flush(true); assert.equal(calls.length, 1);
  pending.resolve(ownedPreview('blob:strict', revoked)); await new Promise(resolve => setImmediate(resolve));
  tree = runtime.render(SentImage, props);
  assert.equal(NativeMessageImage(children(tree)[0].props).props.children.props.src, 'blob:strict');
  runtime.unmount(); assert.deepEqual(revoked, []); load.dispose(); assert.deepEqual(revoked, ['blob:strict']);
});

test('late completions after src changes and unmount stay in their own Session entries without stale view state', async () => {
  const pending = [deferred(), deferred(), deferred()], calls = [], revoked = [];
  const load = createSentImageLoader({ load: source => { calls.push(source); return pending[calls.length - 1].promise; } });
  const runtime = hookRuntime();
  let tree = runtime.render(SentImage, propsFor(load, defaultSrc.replace('turnId=t', 'turnId=a'))); await runtime.flush();
  tree = runtime.render(SentImage, propsFor(load, defaultSrc.replace('turnId=t', 'turnId=b'))); await runtime.flush(); assert.equal(calls.length, 2);
  pending[0].resolve(ownedPreview('blob:old-source', revoked)); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(revoked, []);
  pending[1].resolve(ownedPreview('blob:current-source', revoked)); await new Promise(resolve => setImmediate(resolve));
  tree = runtime.render(SentImage, propsFor(load, defaultSrc.replace('turnId=t', 'turnId=b')));
  assert.equal(NativeMessageImage(children(tree)[0].props).props.children.props.src, 'blob:current-source');
  tree = runtime.render(SentImage, propsFor(load, defaultSrc.replace('turnId=t', 'turnId=c'))); await runtime.flush();
  runtime.unmount(); const before = runtime.states.slice();
  pending[2].resolve(ownedPreview('blob:after-unmount', revoked)); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(runtime.states, before); assert.deepEqual(revoked, []);
  load.dispose(); assert.deepEqual(revoked, ['blob:old-source', 'blob:current-source', 'blob:after-unmount']);
});

test('an initial loader failure retries independently without retaining a stale URL', async () => {
  let calls = 0; const revoked = [];
  const load = createSentImageLoader({ load: async () => ++calls === 1
    ? { status: 'unavailable', dispose() {} } : ownedPreview('blob:retry-success', revoked) });
  const runtime = hookRuntime(), props = propsFor(load);
  let tree = runtime.render(SentImage, props); await runtime.flush(); tree = runtime.render(SentImage, props);
  let thumbnail = NativeMessageImage(children(tree)[0].props);
  assert.match(thumbnail.props.className, /rssh-native-image-error/); thumbnail.props.onClick();
  tree = runtime.render(SentImage, props); await runtime.flush(); tree = runtime.render(SentImage, props);
  thumbnail = NativeMessageImage(children(tree)[0].props);
  assert.equal(calls, 2); assert.equal(thumbnail.props.children.props.src, 'blob:retry-success');
  runtime.unmount(); assert.deepEqual(revoked, []); load.dispose(); assert.deepEqual(revoked, ['blob:retry-success']);
});

test('a remounted view synchronously peeks the existing Session URL without another read', async () => {
  let calls = 0; const revoked = [];
  const load = createSentImageLoader({ load: async () => { calls++; return ownedPreview('blob:cached', revoked); } });
  const first = hookRuntime(), props = propsFor(load);
  let tree = first.render(SentImage, props); await first.flush(); first.unmount(); assert.deepEqual(revoked, []);
  const second = hookRuntime(); tree = second.render(SentImage, props);
  assert.equal(NativeMessageImage(children(tree)[0].props).props.children.props.src, 'blob:cached');
  await second.flush(); assert.equal(calls, 1); second.unmount(); assert.deepEqual(revoked, []);
  load.dispose(); assert.deepEqual(revoked, ['blob:cached']);
});
