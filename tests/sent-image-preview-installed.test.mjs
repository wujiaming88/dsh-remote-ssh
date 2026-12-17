import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('sent-image-preview-installed.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp } from 'node:fs/promises';
import { createNativeSession } from './helpers/native-session.mjs';

// A sent image, from the message that carried it to the address the browser draws it from — for every agent the
// plugin serves, on the app's installed runtime, with its real attachment store and session query.
//
// Measured in the owner's desktop app on 2026-12-08: the image of a message sent to Codex was stored whole
// (79,400 bytes) and the Host could read it, but the page refused to ask for it: the browser code insisted on an
// http(s) address, and the desktop app serves its page over its own scheme, dsh-app://app. The image was shown as
// "Retry preview" for as long as the person cared to click.
if (!process.versions.electron) {
  test('a sent image can be previewed for every agent, on the installed runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE);
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const installed = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const { Context } = await import(installed.resolve('@deepseek-ai/cordis'));
  const { SessionStore } = await import(installed.resolve('@deepseek-ai/dsh-session-store'));
  const { SessionProjectionRegistry } = await import(installed.resolve('@deepseek-ai/dsh-session-projection'));
  const { SessionQueryEngine } = await import(installed.resolve('@deepseek-ai/dsh-session-query'));
  const { LocalAttachmentStore } = await import(installed.resolve('@deepseek-ai/dsh-attachment-local'));
  const sharp = createRequire(installed.resolve('@deepseek-ai/dsh-attachment-local/package.json'))('sharp');
  const { RemoteTurnRecorder, remoteMessageId } = await import('../lib/remote-turn-recorder.js');
  const { createMessageAttachments } = await import('../lib/message-attachments.js');
  const { nativeContentConverter } = await import('../lib/native-content.js');
  const { ACP_AGENTS } = await import('../lib/acp-agents.js');
  const { safeImagePreviewURL, createRemoteAttachmentPreview, rasterHeaderMatches } = await import('../src/client/attachments-model.js');

  // The page's own address: over http(s) in a browser, and over the app's own scheme in the desktop app — where the
  // page's origin is opaque, so an address is recognised as the page's by its scheme and host.
  const PAGES = ['http://127.0.0.1:59426', 'dsh-app://app/assets/index.html'];
  const DESKTOP = PAGES[1];

  test('for every agent, a sent PNG and a sent WebP are listed, read back whole, and accepted as a preview address from a browser page and from the desktop app', async () => {
    const home = await mkdtemp(join(tmpdir(), 'remote-sent-image-preview-'));
    const ctx = new Context(); let recorder;
    try {
      await ctx.plugin(SessionStore);
      await ctx.plugin((await import(installed.resolve('@deepseek-ai/dsh-session-data-persisted'))).PersistedSessionDataService); await ctx.plugin(SessionProjectionRegistry);
      await ctx.plugin(SessionQueryEngine);
      await ctx.plugin(LocalAttachmentStore, { dshHome: home });
      recorder = await RemoteTurnRecorder.create({ sessions: ctx.sessions, sessionProjections: ctx.sessionProjections });
      const dshSessionId = 'native';
      const session = await createNativeSession(ctx, dshSessionId, { meta: { cwd: home } });
      const frame = { create: { width: 4, height: 2, channels: 3, background: { r: 200, g: 30, b: 30 } } };
      const images = [
        { said: 'a PNG', name: 'shot.png', mimeType: 'image/png', data: await sharp(frame).png().toBuffer() },
        // The owner's case: a file named image.png whose bytes are WebP.
        { said: 'a WebP named image.png', name: 'image.png', mimeType: 'image/webp', data: await sharp(frame).webp().toBuffer() },
      ];
      const turns = []; const events = []; let turn = 0;
      for (const agent of Object.keys(ACP_AGENTS)) for (const image of images) {
        const id = 'acp-' + agent;
        // A turn is named as each agent names it; the Host reads it as it is. Each message has a turn of its own.
        const own = image.mimeType === 'image/webp' ? 'b' : 'a';
        const turnId = agent === 'codex' ? 'fcc95875-54de-420b-ac95-e12f3436d65e:54:3a1eae35-5ba9-4bce-824d-4501994c985' + own : 'turn-' + agent + '-' + own;
        const content = await nativeContentConverter(ctx.attachments)([
          { type: 'text', text: 'see attached' },
          { type: 'image', name: image.name, mimeType: image.mimeType, data: image.data.toString('base64') },
        ]);
        turn += 1;
        events.push(['turn/start', { turn }],
          ['user/message', { id: remoteMessageId(dshSessionId, id, turnId), role: 'user', source: { kind: 'user' }, content }, { surfaceOp: 'append' }],
          ['turn/end', { turn, reason: { kind: 'completed' } }]);
        turns.push({ agent, id, turnId, image });
      }
      session.append(events);
      const records = new Map(turns.map(value => [value.id, value]));
      const service = createMessageAttachments({
        record: async args => { assert.ok(records.has(args.id), 'the record of ' + args.id); return { state: { dshSessionId, pendingTurns: 0 } }; },
        query: ctx.sessionQuery, recorder, attachments: ctx.attachments,
      });
      assert.deepEqual([...new Set(turns.map(value => value.agent))], Object.keys(ACP_AGENTS), 'every agent the plugin serves is asked');
      assert.equal(turns.length, Object.keys(ACP_AGENTS).length * 2, 'with each of the two images');
      let first;
      for (const { agent, id, turnId, image } of turns) {
        const said = agent + ': ' + image.said;
        const args = { id, dshSessionId, turnId };
        const listed = await service.list(args);
        assert.equal(listed.status, 'available', said);
        const sent = listed.attachments.find(value => value.type === 'image');
        assert.equal(sent.status, 'available', said); assert.equal(sent.mimeType, image.mimeType, said + ': named as the type its bytes really are');
        assert.ok(sent.bytes > 0 && sent.width > 0 && sent.height > 0, said + ': measured by the app');
        const read = await service.read({ ...args, index: sent.index });
        const bytes = new Uint8Array(read.data);
        assert.ok(Buffer.from(bytes).equals(image.data), said + ': the very bytes that were sent come back');
        assert.ok(rasterHeaderMatches(sent.mimeType, bytes), said + ': what comes back begins as the type it is declared');
        for (const page of PAGES) {
          assert.equal(safeImagePreviewURL(sent.url, page), new URL(sent.url, page).href, said + ': its address is accepted from a page at ' + page);
        }
        // What the browser does with the address, when the Host answers as it does above.
        const preview = await createRemoteAttachmentPreview(sent.url, { origin: DESKTOP, signal: undefined,
          fetch: async () => new Response(new Blob([bytes], { type: sent.mimeType }), { status: 200 }), createURL: () => 'blob:preview', revokeURL() {} });
        assert.equal(preview.status, 'ready', said + ': the preview is made in the desktop app');
        first ??= sent.url;
      }
      // What stays refused: another origin, another route, an extra field, and a page of no origin.
      for (const refused of ['https://elsewhere.example' + first, 'dsh-app://elsewhere' + first, first.replace('/message-image', '/other'), first + '&extra=1', 'data:image/png;base64,AAAA', 'blob:unowned']) {
        assert.equal(safeImagePreviewURL(refused, DESKTOP), null, 'refused: ' + refused);
      }
      assert.equal(safeImagePreviewURL(first, 'null'), null, 'a page of no origin may not ask');
      // An answer that is not the image it says — the type does not match its bytes — is not drawn.
      const mismatched = await createRemoteAttachmentPreview(first, { origin: DESKTOP,
        fetch: async () => new Response(new Blob([new Uint8Array(40)], { type: 'image/png' }), { status: 200 }), createURL: () => 'blob:preview', revokeURL() {} });
      assert.equal(mismatched.status, 'unavailable');
    } finally { if (recorder) await recorder.dispose(); await ctx.fiber.dispose(); }
  });
}
