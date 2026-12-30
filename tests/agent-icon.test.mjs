import test from 'node:test';
import assert from 'node:assert/strict';
import {AGENT_ICON_NAMES,agentMask,agentMark} from '../src/client/agent-icon.js';

test('each remote agent is named, and each one with a mark has it as a one-colour mask or as the official picture', () => {
  assert.deepEqual(AGENT_ICON_NAMES, {claude: 'Claude Code', codex: 'Codex', pi: 'Pi', traecli: 'TRAE', hermes: 'Hermes'});
  for (const agent of ['codex', 'pi', 'traecli']) {
    assert.equal(agentMark(agent), 'mask', agent);
    const mask = agentMask(agent);
    assert.match(mask, /^url\("data:image\/svg\+xml,/);
    assert.match(decodeURIComponent(mask), /viewBox=/);
    assert.match(decodeURIComponent(mask), /fill="#000"/);
  }
  // The TRAE mark is the drawing of the official site icon: a frame with two diamonds.
  assert.match(decodeURIComponent(agentMask('traecli')), /viewBox="0 0 28 21"/);
  // Claude's mark is the official desktop app icon, an orange rounded square with a white starburst: a picture, never a mask.
  assert.equal(agentMark('claude'), 'image');
  assert.equal(agentMask('claude'), '', 'no mask is made of the official app icon');
  // Hermes' mark is the logo of Hermes' own site, a drawn figure: it is the official picture, drawn by the stylesheet in its
  // own colours, and never a mask — a drawing of it made here was not the mark and was taken out.
  assert.equal(agentMark('hermes'), 'image');
  assert.equal(agentMask('hermes'), '', 'no mask is made of a drawn figure');
  assert.equal(agentMask('unknown'), '');
  assert.equal(agentMark('unknown'), '');
});
