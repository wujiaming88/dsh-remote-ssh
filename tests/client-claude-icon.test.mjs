// Claude's mark is the official Claude desktop app icon: an orange rounded square with a white starburst, copied as a picture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { mount, page } from './helpers/client-standins.mjs';
import { standInHermes } from './helpers/hermes-catalog.mjs';

standInHermes();
page();

test('Claude\'s mark is the official orange App icon picture: 64 px, in its own colours, drawn by its rule, never a mask, and carried inside the published bundle', async () => {
  const asset = new URL('../src/client/assets/claude-mark.png', import.meta.url);
  const bytes = readFileSync(asset);
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'a PNG');
  // Reads the 8-bit RGBA, non-interlaced picture as its own bytes state it.
  let at = 8, width, height; const data = [];
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at), type = bytes.toString('latin1', at + 4, at + 8), body = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); assert.deepEqual([...body.subarray(8, 13)], [8, 6, 0, 0, 0], '8 bits per channel, RGBA, not interlaced'); }
    if (type === 'IDAT') data.push(body);
    at += 12 + length; if (type === 'IEND') break;
  }
  const raw = inflateSync(Buffer.concat(data)), stride = width * 4, rows = []; let above = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const kind = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? line[x - 4] : 0, up = above[x], corner = x >= 4 ? above[x - 4] : 0;
      if (kind === 1) line[x] = (line[x] + left) & 255; else if (kind === 2) line[x] = (line[x] + up) & 255;
      else if (kind === 3) line[x] = (line[x] + ((left + up) >> 1)) & 255;
      else if (kind === 4) { const p = left + up - corner, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner); line[x] = (line[x] + (a <= b && a <= c ? left : b <= c ? up : corner)) & 255; }
      else assert.equal(kind, 0, 'a filter the reader knows');
    }
    rows.push(line); above = line;
  }
  assert.deepEqual([width, height], [64, 64], 'the 64 px picture the page needs');
  assert.ok(bytes.length < 16 * 1024, `a small picture — ${bytes.length} bytes`);
  assert.equal(rows[0][3], 0, 'the rounded corner leaves the ground transparent');
  let drawn = 0, orange = 0, white = 0;
  for (const line of rows) for (let x = 0; x < line.length; x += 4) if (line[x + 3] > 250) {
    drawn++; const [r, g, b] = [line[x], line[x + 1], line[x + 2]];
    if (r > 180 && g >= 80 && g <= 160 && b <= 130) orange++;
    if (r > 240 && g > 240 && b > 235) white++;
  }
  assert.ok(drawn > width * height / 2, 'a filled rounded square');
  assert.ok(orange > 500 && white > 300, 'the orange ground and the white starburst are both in it');
  // The stylesheet clears the mask box for every picture and gives Claude its own picture; it has no dark variant.
  const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8');
  const base = /^\[data-rssh-mark="image"\] \{([^}]*)\}$/m.exec(css);
  assert.ok(base, 'a picture clears the mask box'); assert.match(base[1], /background: none;/);
  const claude = /^\[data-rssh-mark="image"\]\[data-rssh-agent="claude"\] \{([^}]*)\}$/m.exec(css);
  assert.ok(claude, 'Claude has a rule of its own'); assert.match(claude[1], /background-image: url\('\.\/assets\/claude-mark\.png'\);/);
  assert.equal(css.split('claude-mark.png').length - 1, 1, 'the Claude picture is named once, for every place its mark is drawn');
  const dark = css.split('\n').find(line => line.startsWith('@media (prefers-color-scheme: dark)'));
  assert.ok(dark); assert.equal(dark.includes('claude'), false, 'the official icon is the same in either theme');
  // The published bundle carries the picture itself, with no file path left behind.
  const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(bundle.includes(`data:image/png;base64,${bytes.toString('base64')}`), 'the Claude picture is carried inside the published bundle');
  assert.equal(bundle.includes('assets/claude-mark.png'), false, 'no path is left that the published package could not serve');
  // A control that draws the mark for Claude gets the picture kind, with no mask over it.
  const { AgentMark } = await import('../src/client/agent-mark.js');
  const mark = mount(AgentMark, { agent: 'claude' });
  assert.equal(mark.type, 'span'); assert.equal(mark.props.className, 'rssh-agent-mark');
  assert.equal(mark.props['data-rssh-mark'], 'image', 'the stylesheet is told to draw the picture');
  assert.equal(mark.props['data-rssh-agent'], 'claude', 'and which Agent\'s picture to draw');
  assert.equal(mark.props.style, undefined, 'with no mask over it'); assert.equal(mark.props['aria-hidden'], 'true');
});
