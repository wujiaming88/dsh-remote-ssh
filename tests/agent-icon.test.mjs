import test from 'node:test';
import assert from 'node:assert/strict';
import {AGENT_ICON_NAMES,agentMask} from '../src/client/agent-icon.js';

test('each remote agent is named, and each one with a mark has a monochrome mask', () => {
  assert.deepEqual(AGENT_ICON_NAMES, {claude: 'Claude Code', codex: 'Codex', pi: 'Pi', traecli: 'TRAE CLI'});
  for (const agent of ['claude', 'codex', 'pi', 'traecli']) {
    const mask = agentMask(agent);
    assert.match(mask, /^url\("data:image\/svg\+xml,/);
    assert.match(decodeURIComponent(mask), /viewBox=/);
    assert.match(decodeURIComponent(mask), /fill="#000"/);
  }
  // The TRAE mark is the drawing of the official site icon: a frame with two diamonds.
  assert.match(decodeURIComponent(agentMask('traecli')), /viewBox="0 0 28 21"/);
  assert.equal(agentMask('unknown'), '');
});
