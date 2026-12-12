import test from 'node:test';
import assert from 'node:assert/strict';
import {AGENT_ICON_NAMES,agentMask} from '../src/client/agent-icon.js';

test('each remote agent is named, and each one with a mark has a monochrome mask', () => {
  assert.deepEqual(AGENT_ICON_NAMES, {claude: 'Claude Code', codex: 'Codex', pi: 'Pi', traecli: 'TRAE', hermes: 'Hermes'});
  for (const agent of ['claude', 'codex', 'pi', 'traecli', 'hermes']) {
    const mask = agentMask(agent);
    assert.match(mask, /^url\("data:image\/svg\+xml,/);
    assert.match(decodeURIComponent(mask), /viewBox=/);
    assert.match(decodeURIComponent(mask), /fill="#000"/);
  }
  // The TRAE mark is the drawing of the official site icon: a frame with two diamonds.
  assert.match(decodeURIComponent(agentMask('traecli')), /viewBox="0 0 28 21"/);
  // The Hermes mark is this plugin's own drawing: one closed path in a 24 by 24 box, a diamond, a staff, two wings, two fins and a base.
  const hermes = decodeURIComponent(agentMask('hermes'));
  assert.match(hermes, /^url\("data:image\/svg\+xml,<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24"><path fill="#000" d="M12 \.5 15\.5 4 12 7\.5 8\.5 4zM11 6h2v16h-2zM11 10\.5 2 7\.5v3l9 3zM13 10\.5l9-3v3l-9 3zM11 17 5\.5 15v2\.5L11 19\.5zM13 17l5\.5-2v2\.5L13 19\.5zM8 22h8v1\.5H8z"\/><\/svg>"\)$/);
  assert.equal(agentMask('unknown'), '');
});
