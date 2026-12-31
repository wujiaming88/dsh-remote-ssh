// The slash menu's model, pinned against real command lists. Every command
// named here was read from a Session's `commands` event (codex x10, Claude x9,
// pi x6 journals on 2026-12-04); none is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acpCommandFace, acpCommandGroups, acpCommandIsSkill, acpCommandName,
  acpCommandSection, acpCommandSectioned, acpCommandTakesNoInput,
  acpNoInputCommandWithArguments,
} from '../src/client/presentation.js';

const codex = [
  { name: 'plan', description: 'Turn plan mode on.', input: null },
  { name: 'mcp', description: 'Manage MCP server configurations.', input: null },
  // a built-in whose description mentions "skills": must stay a built-in
  { name: 'skills', description: 'List available skills.', input: null },
  { name: '$agentkit-auth', description: '登录、切换 AgentKit 云账号或 SSO 身份。', input: null },
  { name: '$agentkit-cli', description: 'AgentKit CLI 总入口。', input: null },
  { name: '$lark-approval', description: '飞书审批：查询和处理审批待办。', input: null },
];
// Claude Code tags its "user"-scope skills in the description, with ASCII
// parentheses. Everything else is bare: built-ins, skills filed under other
// scopes, and plugin subcommands.
const claude = [
  { name: 'agentkit-auth', description: '登录、切换 AgentKit 云账号或 SSO 身份，检查登录状态及管理登录配置；用于 agentkit auth 和 login/logout/whoami。 (user)', input: null },
  { name: 'visual-explainer:diff-review', description: '(visual-explainer) Generate a visual diff review for code changes', input: null },
  { name: 'compact', description: 'Compact conversation history', input: { hint: '[on|off]' } },
  { name: 'context', description: 'Show current context usage', input: null },
  { name: 'effort', description: 'Set effort level', input: { hint: '[low|medium|high|xhigh|max|auto|ultracode [on|off]]' } },
];
// pi names skills "skill:<name>"; its bare rows are extension and prompt
// commands, which it files under two different sources but sends identical.
const pi = [
  { name: 'llama', description: 'Manage llama.cpp router models', input: null },
  { name: 'mcp', description: 'Manage MCP servers: sign in, reconnect, enable or disable, and change exposure', input: null },
  { name: 'skill:lark-approval', description: '飞书审批：查询和处理审批待办/已办/实例。', input: null },
  { name: 'skill:find-skills', description: 'Helps users discover and install agent skills.', input: null },
];

test('codex: a leading "$" is the skill marker, and nothing else is', () => {
  assert.equal(acpCommandSectioned('codex'), true);
  assert.deepEqual(acpCommandGroups(codex, '', 'codex').map(group => [group.kind, group.items.map(acpCommandName)]), [
    ['builtin', ['plan', 'mcp', 'skills']],
    ['skill', ['$agentkit-auth', '$agentkit-cli', '$lark-approval']],
  ]);
  // The old rule filed this under Skills because its description says "skills".
  assert.equal(acpCommandIsSkill(codex[2], 'codex'), false);
  // each section keeps the agent's own order
  assert.equal(acpCommandGroups(codex, '', 'codex')[1].items[0], codex[3]);
});

test('pi: "skill:" is the skill marker; its bare commands are one section', () => {
  assert.equal(acpCommandSectioned('pi'), true);
  assert.deepEqual(acpCommandGroups(pi, '', 'pi').map(group => [group.kind, group.items.map(acpCommandName)]), [
    ['builtin', ['llama', 'mcp']],
    ['skill', ['skill:lark-approval', 'skill:find-skills']],
  ]);
});

test('Claude: one unsectioned list in its own order, with nothing altered', () => {
  assert.equal(acpCommandSectioned('claude'), false);
  const groups = acpCommandGroups(claude, '', 'claude');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, 'all');
  // the exact order Claude sent, built-ins and skills interleaved alphabetically
  assert.deepEqual(groups[0].items.map(acpCommandName), claude.map(command => command.name));
  // not one description is rewritten: the (user) tag is Claude's own and stays
  for (const command of claude) {
    assert.equal(acpCommandFace(command, 'claude').description, command.description);
    assert.equal(acpCommandFace(command, 'claude').skill, false);
  }
  // the tag is ASCII, not fullwidth — pinned so no reader goes looking for （
  assert.ok(claude[0].description.endsWith(' (user)'));
});

test('a sectioned agent, a search that misses a section, drops that section', () => {
  assert.deepEqual(acpCommandGroups(codex, 'plan', 'codex').map(group => group.kind), ['builtin']);
  assert.deepEqual(acpCommandGroups(codex, 'lark', 'codex').map(group => group.kind), ['skill']);
  assert.deepEqual(acpCommandGroups(claude, 'effort', 'claude').map(group => group.kind), ['all']);
  assert.deepEqual(acpCommandGroups(codex, 'no-such-command', 'codex'), []);
});

test('search matches the short name, the typed name, the description and the hint', () => {
  const names = query => acpCommandGroups(codex, query, 'codex').flatMap(group => group.items).map(acpCommandName);
  assert.deepEqual(names('agentkit-auth'), ['$agentkit-auth']);           // short name
  assert.deepEqual(names('$agentkit-auth'), ['$agentkit-auth']);          // typed name
  assert.deepEqual(names('飞书'), ['$lark-approval']);                    // description
  assert.deepEqual(names('审批'), ['$lark-approval']);                    // description, CJK
  assert.deepEqual(acpCommandGroups(claude, 'ultracode', 'claude')[0].items.map(acpCommandName), ['effort']); // input.hint
  // case and surrounding space do not matter
  assert.deepEqual(names('  LARK-APPROVAL '), ['$lark-approval']);
});

test('the face strips the skill prefix into an alias, and never invents one', () => {
  assert.deepEqual(acpCommandFace(codex[4], 'codex'), { skill: true, name: 'agentkit-cli', alias: '$agentkit-cli', description: codex[4].description });
  assert.deepEqual(acpCommandFace(pi[2], 'pi'), { skill: true, name: 'lark-approval', alias: 'skill:lark-approval', description: pi[2].description });
  // a built-in has no alias: its name is already what is typed
  assert.equal(acpCommandFace(codex[0], 'codex').alias, null);
  // Claude and unknown agents: full name as the name, no alias
  assert.equal(acpCommandFace(claude[0], 'claude').name, 'agentkit-auth');
  assert.equal(acpCommandFace(claude[0], 'claude').alias, null);
  assert.equal(acpCommandFace({ name: 'skill:x' }, 'some-other-agent').alias, null);
  // a leading slash is not part of the name
  assert.equal(acpCommandFace({ name: '/plan' }, 'codex').name, 'plan');
});


test('a command takes no input only where the Agent reports that, and never for its skills', () => {
  assert.equal(acpCommandTakesNoInput(codex[0], 'codex'), true, 'Codex /plan declares input: null');
  assert.equal(acpCommandTakesNoInput({ name: 'status' }, 'traecli'), true, 'an omitted input means the same as null');
  assert.equal(acpCommandTakesNoInput({ name: 'help', input: null }, 'hermes'), true, 'Hermes reports its built-ins without input');
  assert.equal(acpCommandTakesNoInput({ name: 'review', input: { hint: 'instructions' } }, 'codex'), false, 'a command with an input hint takes input');
  assert.equal(acpCommandTakesNoInput(claude[2], 'claude'), false, 'Claude hints are optional, so they do not decide the rule');
  assert.equal(acpCommandTakesNoInput(codex[3], 'codex'), false, 'a Codex skill keeps its prompt text');
  assert.equal(acpCommandTakesNoInput(pi[0], 'pi'), false, 'Pi reports no input metadata, so nothing is assumed');
  assert.equal(acpCommandTakesNoInput({ name: 'help', input: null }, 'some-other-agent'), false, 'an unknown Agent is not guessed at');
  assert.equal(acpCommandTakesNoInput(null, 'codex'), false);
});

test('arguments after a no-input command are named before the line is sent', () => {
  const withInput = { name: 'review', input: { hint: 'instructions' } };
  const commands = [...codex, withInput, { name: 'empty-hint', input: { hint: '' } }];
  assert.equal(acpNoInputCommandWithArguments('/plan 帮我调研', commands, 'codex'), 'plan');
  assert.equal(acpNoInputCommandWithArguments('  /PLAN\tdo it  ', commands, 'codex'), 'plan', 'the command is case-insensitive and may follow leading space');
  assert.equal(acpNoInputCommandWithArguments('/plan', commands, 'codex'), null, 'a bare command is allowed');
  assert.equal(acpNoInputCommandWithArguments('/plan   ', commands, 'codex'), null, 'as is one followed only by whitespace');
  assert.equal(acpNoInputCommandWithArguments('/plan\nnext', commands, 'codex'), 'plan', 'a new line is still an argument');
  assert.equal(acpNoInputCommandWithArguments('/plan 帮我调研', commands, 'claude'), null, 'Claude keeps its old rule because its input field is only a hint');
  assert.equal(acpNoInputCommandWithArguments('/init repo', [{ name: 'init', input: null }], 'traecli'), 'init', 'TRAE built-ins that take no input are covered too');
  assert.equal(acpNoInputCommandWithArguments('/help me', [{ name: 'help', input: null }], 'hermes'), 'help', 'and so are Hermes built-ins');
  assert.equal(acpNoInputCommandWithArguments('/review this', commands, 'codex'), null, 'a command with an input hint is left alone');
  assert.equal(acpNoInputCommandWithArguments('/empty-hint this', commands, 'codex'), null, 'an input object still means input, even with an empty hint');
  assert.equal(acpNoInputCommandWithArguments('/$agentkit-auth please', commands, 'codex'), null, 'a skill is never refused');
  assert.equal(acpNoInputCommandWithArguments('/llama list', commands, 'pi'), null, 'Pi keeps the old insertion rule');
  assert.equal(acpNoInputCommandWithArguments('/missing args', commands, 'codex'), null, 'a command the Agent did not report is not invented');
  assert.equal(acpNoInputCommandWithArguments('text /plan args', commands, 'codex'), null, 'only a line that starts with the command counts');
  assert.equal(acpNoInputCommandWithArguments('/plan args', [null, undefined, { name: '' }], 'codex'), null, 'malformed rows do not throw');
});

test('what gets typed on pick is the exact command the agent will receive', () => {
  // acpCommandName is the composer's source of truth and is left alone.
  assert.equal(`/${acpCommandName(codex[4])} `, '/$agentkit-cli ');
  assert.equal(`/${acpCommandName(pi[2])} `, '/skill:lark-approval ');
  assert.equal(`/${acpCommandName(claude[1])} `, '/visual-explainer:diff-review ');
});

test('an agent nothing is known about is not sectioned', () => {
  for (const agent of [undefined, null, '', 'some-other-agent', 'constructor', '__proto__', 'toString']) {
    assert.equal(acpCommandSectioned(agent), false, String(agent));
    // its rows are not read as skills even when they look like another agent's
    assert.equal(acpCommandIsSkill({ name: 'skill:x' }, agent), false, String(agent));
    assert.equal(acpCommandIsSkill({ name: '$x' }, agent), false, String(agent));
    assert.deepEqual(acpCommandGroups([{ name: 'skill:x' }, { name: '$y' }], '', agent).map(group => [group.kind, group.items.length]), [['all', 2]]);
    assert.equal(acpCommandSection({ name: 'skill:x' }, agent), 'builtin');
  }
});

test('malformed rows are skipped, not thrown on', () => {
  // Rows come off the wire and can be anything. The list itself is the caller's:
  // state.commands is always an array (initialState, applySnapshot, the reducer).
  const rows = [null, undefined, {}, { name: '' }, { name: '   ' }, { name: '/plan' }, 'text', 7];
  assert.deepEqual(acpCommandGroups(rows, '', 'codex').flatMap(group => group.items).map(acpCommandName), ['plan']);
  assert.deepEqual(acpCommandGroups([], '', 'codex'), []);
  assert.deepEqual(acpCommandGroups([{ name: '   ' }], '', 'codex'), []);
  assert.equal(acpCommandGroups(codex, undefined, 'codex').flatMap(group => group.items).length, codex.length);
});
