// Where a sent image may be drawn from. Measured in the owner's desktop app on 2026-12-08: a message's image
// (79,400 bytes, stored whole, readable by the Host) was shown as "Retry preview" because the browser code would
// only ask for an image over http(s) — and the desktop app serves its page over its own scheme, dsh-app://app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { safeImagePreviewURL, createRemoteAttachmentPreview, isPageAddress, rasterHeaderMatches } from '../src/client/attachments-model.js';
import { isToolImageSource } from '../src/client/output-image-model.js';

const ADDRESS = '/remote-ssh/v3/message-image?' + new URLSearchParams({ id: 'acp-codex', dshSessionId: 'session-1', turnId: 'turn-1', index: '0' });
const TOOL = '/remote-ssh/v3/tool-image?' + new URLSearchParams({ id: 'acp-codex', dshSessionId: 'session-1', generation: '3', seq: '7', toolCallId: 'call-1', sourceSessionId: 'acp-codex', href: '/tmp/out.png' });
// A browser tab, and a page of the desktop app (whose origin is opaque — it serialises as "null").
const BROWSER = 'http://127.0.0.1:59426', DESKTOP = 'dsh-app://app/assets/index.html';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('an address of a sent image is the page\'s own when its scheme and host are the page\'s — in a browser tab and in the desktop app', () => {
  assert.equal(new URL(DESKTOP).origin, 'null', 'the desktop page has no origin to compare with');
  for (const page of [BROWSER, DESKTOP]) {
    assert.equal(safeImagePreviewURL(ADDRESS, page), new URL(ADDRESS, page).href, 'accepted from a page at ' + page);
    assert.equal(safeImagePreviewURL(new URL(ADDRESS, page).href, page), new URL(ADDRESS, page).href, 'the full address too');
  }
});

test('what is refused stays refused from the desktop app as from a browser: another origin, another route, another field, another scheme', () => {
  const full = new URL(ADDRESS, DESKTOP).href;
  for (const page of [BROWSER, DESKTOP]) {
    for (const refused of ['https://elsewhere.example' + ADDRESS, 'data:image/png;base64,AAAA', 'blob:unowned', 'javascript:alert(1)', ADDRESS + '&extra=1', ADDRESS.replace('index=0', 'index=0&index=1'),
      ADDRESS.replace('/message-image', '/api/listForwards'), ADDRESS.replace('/message-image', '/message-image/')]) {
      assert.equal(safeImagePreviewURL(refused, page), null, 'refused: ' + refused);
    }
    const user = new URL(full); user.username = 'someone';
    assert.equal(safeImagePreviewURL(user.href, page), null, 'an address with a user in it');
  }
  assert.equal(safeImagePreviewURL('dsh-app://elsewhere' + ADDRESS, DESKTOP), null, 'another host of the same scheme');
  assert.equal(safeImagePreviewURL(ADDRESS, 'file:///Applications/app/index.html'), null, 'a page opened from a file');
  assert.equal(safeImagePreviewURL(ADDRESS, 'null'), null, 'a page of no address');
  assert.equal(safeImagePreviewURL(ADDRESS, undefined ?? 'null'), null);
});

test('an image an agent read is recognised the same way', () => {
  for (const page of [BROWSER, DESKTOP]) assert.equal(isToolImageSource(TOOL, page), true, 'from ' + page);
  assert.equal(isToolImageSource('https://elsewhere.example' + TOOL, DESKTOP), false);
  assert.equal(isToolImageSource(ADDRESS, DESKTOP), false, 'a sent image\'s address is not a tool image\'s');
});

test('isPageAddress names the rule: the page\'s scheme and host, over http, https or the app\'s own scheme', () => {
  assert.equal(isPageAddress(new URL(ADDRESS, DESKTOP), DESKTOP), true);
  assert.equal(isPageAddress(new URL('https://127.0.0.1:59426/x'), BROWSER), false, 'another scheme');
  assert.equal(isPageAddress(new URL('http://127.0.0.1:59427/x'), BROWSER), false, 'another port');
  assert.equal(isPageAddress(new URL('file:///x'), 'file:///x'), false, 'a file is not a page that may be asked');
  assert.equal(isPageAddress(new URL('dsh-app:///x'), 'dsh-app://app/x'), false, 'no host');
});

test('the preview of a sent image is made in the desktop app when the Host answers with the image it declared', async () => {
  const fetch = async () => new Response(new Blob([png], { type: 'image/png' }), { status: 200 });
  const created = [];
  const preview = await createRemoteAttachmentPreview(ADDRESS, { origin: DESKTOP, fetch, createURL: blob => { created.push(blob); return 'blob:preview-1'; }, revokeURL() {} });
  assert.equal(preview.status, 'ready', 'asked for, and drawn'); assert.equal(preview.url, 'blob:preview-1');
  assert.equal(created[0].type, 'image/png');
  preview.dispose();
  // An answer whose bytes are not of the type it declares is not drawn: that is a different refusal, and it stays.
  const other = await createRemoteAttachmentPreview(ADDRESS, { origin: DESKTOP, fetch: async () => new Response(new Blob([new Uint8Array(64)], { type: 'image/png' }), { status: 200 }),
    createURL: () => 'blob:preview-2', revokeURL() {} });
  assert.equal(other.status, 'unavailable');
  assert.ok(rasterHeaderMatches('image/webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'a WebP is recognised by its bytes, as the owner\'s image was');
});
