import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {transportFailureKind, transportErrorDetails} from '../src/client/transport-error.js';

const createElement = (type, props, ...children) => ({type, props: {...props, ...(children.length ? {children: children.length === 1 ? children[0] : children} : {})}});
Object.assign(globalThis, {h: createElement, NativeIcon: 'NativeIcon', transportFailureKind, transportErrorDetails});
function component(file, name) {
  const url = new URL('../src/client/' + file, import.meta.url);
  const source = readFileSync(url, 'utf8');
  return runInThisContext(source.replace(/^import .*;$/gm, row => ' '.repeat(row.length)).replace(/^export /gm, '       ') + `\n${name};`, {filename: url.href});
}
const AcpTransportError = component('transport-error-view.js', 'AcpTransportError');
const children = tree => { const value = tree?.props?.children; return Array.isArray(value) ? value.filter(Boolean) : [value].filter(Boolean); };
function find(node, predicate, found = []) { if (!node || typeof node !== 'object') return found; if (predicate(node)) found.push(node); for (const child of children(node)) find(child, predicate, found); return found; }
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : children(node).map(text).join('');
const t = key => key;

const adapterExit = 'ACP adapter 退出（code=255, signal=null） | stderr: bash: cannot set terminal process group (-1): Inappropriate ioctl for device\nbash: no job control in this shell\nbash: /home/linuxbrew/.linuxbrew/bin/brew: No such file or directory\n[dsh-acp-runtime] {"type":"ready","agent":"claude"}\n[session/models] sessionId=abc phase=read-transcript-tail\n[authStatus] session account carries no identity signal\nRead from remote host 10.37.34.107: Can\'t assign requested address\nclient_loop: send disconnect: Broken pipe';

test('a lost SSH/ACP connection and an exited adapter are named apart from other Agent errors', () => {
  assert.equal(transportFailureKind('ACP connection closed'), 'connection');
  assert.equal(transportFailureKind('ACP adapter 退出（code=255, signal=null） | stderr: ... Broken pipe'), 'connection');
  assert.equal(transportFailureKind('ACP adapter 退出（code=1, signal=null）'), 'adapter');
  assert.equal(transportFailureKind('ACP adapter 启动失败: ssh spawn failed'), 'adapter');
  assert.equal(transportFailureKind('agent crashed'), null);
  assert.equal(transportFailureKind(''), null);
});

test('the collapsed details keep the cause and drop shell/startup noise and routine debug output', () => {
  const details = transportErrorDetails(adapterExit);
  assert.match(details, /^ACP adapter 退出（code=255, signal=null）/);
  assert.match(details, /Read from remote host 10\.37\.34\.107: Can't assign requested address/);
  assert.match(details, /client_loop: send disconnect: Broken pipe/);
  for (const noise of ['cannot set terminal process group', 'no job control', 'linuxbrew', '"type":"ready"', '[session/models]', '[authStatus]']) assert.ok(!details.includes(noise), noise + ' is not part of the cause');
  assert.equal(transportErrorDetails('agent crashed'), 'agent crashed');
});

test('a transport failure is a short alert with its raw log collapsed behind View details', () => {
  const tree = AcpTransportError({item: {text: adapterExit}, t});
  assert.equal(tree.props.className, 'rssh-transport-error');
  assert.equal(tree.props.role, 'alert');
  assert.equal(text(find(tree, node => node.props?.className === 'rssh-transport-error-title')[0]), 'flow.connectionLostTitle');
  assert.equal(text(find(tree, node => node.props?.className === 'rssh-transport-error-detail')[0]), 'flow.connectionLostDetail');
  const details = find(tree, node => node.type === 'details')[0];
  assert.ok(details, 'the raw log has a disclosure');
  assert.equal(details.props.open, undefined, 'collapsed by default');
  assert.equal(text(find(tree, node => node.type === 'summary')[0]), 'flow.viewDetails');
  const raw = text(find(tree, node => node.props?.className === 'rssh-transport-error-raw')[0]);
  assert.match(raw, /Read from remote host/);
  assert.doesNotMatch(raw, /linuxbrew|cannot set terminal process group|\[session\/models\]/);
  assert.equal(find(tree, node => node.props?.name === 'warning').length, 1, 'the warning icon marks the failure');
});

test('an adapter that exited without a network cause is named as an adapter failure, and unrelated errors are left alone', () => {
  const adapter = AcpTransportError({item: {text: 'ACP adapter 退出（code=1, signal=null） | stderr: fatal error'}, t});
  assert.equal(text(find(adapter, node => node.props?.className === 'rssh-transport-error-title')[0]), 'flow.adapterFailedTitle');
  assert.equal(text(find(adapter, node => node.props?.className === 'rssh-transport-error-detail')[0]), 'flow.adapterFailedDetail');
  assert.equal(AcpTransportError({item: {text: 'agent crashed'}, t}), null);
});
