import test from 'node:test';
import assert from 'node:assert/strict';
import {AGENT_ICON_NAMES,agentMask} from '../src/client/agent-icon.js';

test('each remote agent is named, and each one with a mark has a monochrome mask', () => {
  assert.deepEqual(AGENT_ICON_NAMES, {claude: 'Claude Code', codex: 'Codex', pi: 'Pi', traecli: 'TRAE CLI'});
  for (const agent of ['claude', 'codex', 'pi']) {
    const mask = agentMask(agent);
    assert.match(mask, /^url\("data:image\/svg\+xml,/);
    assert.match(decodeURIComponent(mask), /viewBox=/);
    assert.match(decodeURIComponent(mask), /fill="#000"/);
  }
  // TRAE CLI has no official mark available here, so it shows none in place of one.
  assert.equal(agentMask('traecli'), '');
  assert.equal(agentMask('unknown'), '');
});
