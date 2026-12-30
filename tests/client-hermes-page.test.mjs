// Hermes on the page, as the contract between the Host and the page states it. The real modules are driven through the
// stand-ins of tests/helpers/client-standins.mjs; the catalog is the real one, which must name Hermes as the contract does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mount, newHooks, unmountAll, nodes, text, page, rejections, settle } from './helpers/client-standins.mjs';
import { standInHermes, hermesMatchesContract } from './helpers/hermes-catalog.mjs';

standInHermes();
page();
const { react: React } = globalThis.__ecStandins;
const standins = globalThis.__ecStandins;

const catalog = await import('../lib/acp-agents.js');
const { messages: setupMessages } = await import('../src/client/session-setup.js');
const { messages: flowMessages } = await import('../src/client/workspaces.js');
const base = await import('../src/client/zh.js');
const { default: en } = await import('../src/client/en.js');
const { composerConfiguration } = await import('../src/client/native-composer-model.js');

// The words of a language as the page holds them, merged as the app merges them.
const table = lang => ({ ...(lang === 'zh' ? base.default : en), ...flowMessages[lang], ...setupMessages[lang] });
const word = (lang, key) => { const value = table(lang)[key]; assert.ok(typeof value === 'string' && value, `${lang}: ${key} is said`); return value; };

// What a conversation passes for its Agent: whether the catalog says its modes govern file edits only.
const editsOnly = agent => catalog.ACP_AGENTS[agent]?.modeScope === 'edits';
// What Hermes reports for a session, as recorded on the owner's machines: its three modes with its own descriptions, and
// the same modes a second time as a config option of category `mode`, under other ids.
const HERMES_MODES = { currentModeId: 'default', availableModes: [
  { id: 'default', name: 'Default', description: 'Ask before edits.' },
  { id: 'accept_edits', name: 'Accept Edits', description: 'Auto-allow workspace and temp-dir edits; still asks for sensitive paths.' },
  { id: 'dont_ask', name: "Don't Ask", description: 'Auto-allow file edits for this session except sensitive paths.' }] };
const HERMES_CONFIG = { modes: HERMES_MODES, models: null, reasoning: null,
  configOptions: [{ id: 'edit_approval_policy', name: 'Edit Approval Policy', category: 'mode', type: 'select', currentValue: 'ask',
    options: [{ value: 'ask', name: 'Ask' }, { value: 'workspace_session', name: 'Workspace Session' }, { value: 'session', name: 'Session' }] }] };

test('the catalog names Hermes as the contract does, in the fields the page reads', () => {
  assert.equal(hermesMatchesContract(catalog.ACP_AGENTS), null);
  assert.equal(hermesMatchesContract({ ...catalog.ACP_AGENTS, hermes: { ...catalog.ACP_AGENTS.hermes, modeScope: 'all' } }), 'modeScope: "all"', 'a difference is named by its field');
  assert.equal(hermesMatchesContract({ claude: catalog.ACP_AGENTS.claude }), 'the catalog has no Hermes');
  // The real table is the file\'s own, whichever way the entry reached the test.
  assert.ok(catalog.REAL_ACP_AGENTS.hermes, 'the Host has added the entry');
});

test('the scope sentence and each permission of Hermes are said in both languages, and no other Agent is given them', () => {
  assert.equal(word('zh', 'session.setup.modeScopeEdits'), 'Hermes 的权限模式只管文件修改；终端命令是否先询问，由 Hermes 自己的配置决定。');
  assert.equal(word('en', 'session.setup.modeScopeEdits'), "Hermes' permission modes cover file edits only; whether a terminal command asks first is set in Hermes' own configuration.");
  // Each permission is named as Hermes names what it does, and never as more than it does.
  const names = { zh: { default: 'Default · 修改前询问', acceptEdits: 'Accept Edits · 自动允许工作区内的文件修改', bypass: "Don't Ask · 本会话的文件修改不再询问" },
    en: { default: 'Default · asks before edits', acceptEdits: 'Accept Edits · auto-allow workspace and temp-dir edits', bypass: "Don't Ask · auto-allow file edits for this session" } };
  for (const lang of ['zh', 'en']) for (const permission of ['default', 'acceptEdits', 'bypass']) assert.equal(word(lang, `session.setup.hermes.${permission}`), names[lang][permission]);
  // Every permission of every Agent has a name in both languages: a `default` permission has none in the general table, so an Agent offering it brings its own.
  for (const agent of catalog.ACP_AGENT_IDS) for (const permission of catalog.agentPermissions(agent)) {
    const own = ['codex', 'pi', 'traecli', 'hermes'].includes(agent);
    const key = own ? `session.setup.${agent}.${catalog.agentPermissions(agent).length === 1 ? 'default' : permission}` : `rssh.flow.${permission}`;
    for (const lang of ['zh', 'en']) assert.ok(table(lang)[key], `${agent} ${permission} ${lang}: ${key}`);
  }
});

test('the composer of a Hermes conversation offers the three modes it advertises, each with its own account, and the scope notice under them', () => {
  const t = key => key;
  const hers = composerConfiguration(HERMES_CONFIG, t, false, null, true);
  assert.deepEqual(hers.permission.options, [
    { id: 'default', label: 'Default', description: 'Ask before edits.' },
    { id: 'accept_edits', label: 'Accept Edits', description: 'Auto-allow workspace and temp-dir edits; still asks for sensitive paths.' },
    { id: 'dont_ask', label: "Don't Ask", description: 'Auto-allow file edits for this session except sensitive paths.' }]);
  assert.equal(hers.permission.note, 'session.setup.modeScopeEdits');
  // The mode option reported a second time is no second switch: it makes no control, and the ids stay the ones in `modes`.
  assert.deepEqual(hers.selectors, []);
  assert.equal(hers.modelSelection, null);
  assert.deepEqual(hers.permission.value, 'default');
});

test('the composers of the other four Agents read exactly as before, whatever they report', () => {
  const t = key => key;
  const bare = { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan' }, { id: 'bypass', name: 'Full access' }] };
  for (const agent of catalog.ACP_AGENT_IDS.filter(agent => agent !== 'hermes')) {
    for (const modes of [bare, HERMES_MODES]) {
      const { permission } = composerConfiguration({ modes }, t, false, null, editsOnly(agent));
      assert.deepEqual(permission, { label: 'acp.mode', value: modes.currentModeId, disabled: false,
        options: modes.availableModes.map(({ id, name }) => ({ id, label: name })) }, agent);
    }
  }
  // No Agent named: the same.
  assert.deepEqual(composerConfiguration({ modes: HERMES_MODES }, t).permission.options.map(option => option.description), [undefined, undefined, undefined]);
  assert.equal(composerConfiguration({ modes: HERMES_MODES }, t).permission.note, undefined);
});

test('a Hermes mode without a description shows its name alone', () => {
  const t = key => key;
  const { permission } = composerConfiguration({ modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'accept_edits' }] } }, t, true, null, true);
  assert.deepEqual(permission.options, [{ id: 'default', label: 'Default' }, { id: 'accept_edits', label: 'accept_edits' }]);
  assert.equal(permission.disabled, true);
});

test('the scope notice is a plain last row of the open permission menu, not a choice, and is absent for the other Agents', async t => {
  const { composerSeats } = await import('../src/client/acp-model-select.js');
  // The mode seat is the one `modes` of the seats; it is the plugin's own Select, with what the configuration gave it.
  const seats = agent => composerSeats(composerConfiguration(HERMES_CONFIG, key => key, false, null, editsOnly(agent)), () => {}).modes;
  const hermes = seats('hermes');
  assert.equal(hermes.props.note, 'session.setup.modeScopeEdits');
  assert.deepEqual(hermes.props.options.map(option => option.id), ['default', 'accept_edits', 'dont_ask']);
  for (const agent of catalog.ACP_AGENT_IDS.filter(agent => agent !== 'hermes')) assert.equal(seats(agent).props.note, undefined, agent);
  // Drawn as the menu draws it: three choices, a rule, and then the sentence.
  const { Select } = await import('../src/client/shared.js');
  t.after(unmountAll); const none = rejections(t);
  const tree = mount(Select, { label: '权限', value: 'default', options: hermes.props.options, note: 'Hermes 的权限模式只管文件修改；终端命令是否先询问，由 Hermes 自己的配置决定。', onChange() {} }, newHooks());
  // The Select hands its items to the menu it opens.
  const menuOf = tree => nodes(tree, node => node.type?.name === 'Menu')[0].props.items;
  const items = menuOf(tree);
  assert.deepEqual(items.map(item => item.type ?? 'choice'), ['choice', 'choice', 'choice', 'separator', 'note']);
  assert.equal(items.at(-1).id, '__note');
  assert.equal(items.at(-1).label, 'Hermes 的权限模式只管文件修改；终端命令是否先询问，由 Hermes 自己的配置决定。');
  // With no note the items are the choices and nothing else.
  const plain = mount(Select, { label: '权限', value: 'default', options: hermes.props.options, onChange() {} }, newHooks());
  assert.deepEqual(menuOf(plain).map(item => item.id), ['default', 'accept_edits', 'dont_ask']);
  await none();
});

test('a usage pill lists its reported token buckets and never a cost row, with or without a reported cost', async t => {
  const { usageDetails } = await import('../src/client/usage-model.js');
  // What the Host records of Hermes' `usage_update`: how much of the context is used; no `cost`.
  const state = { usage: { used: 12340, size: 512000 }, config: HERMES_CONFIG, binding: { agent: 'hermes', agentLabel: 'Hermes' }, connected: true,
    turns: { a: { status: 'completed', tokens: { input: 12299, output: 41, total: 12340 } } } };
  const details = usageDetails(state);
  assert.equal(details.cost, null);
  assert.equal(details.agent, 'Hermes');
  assert.equal(details.mode, 'Default');
  assert.equal(details.percent, 12340 / 512000 * 100);
  const { UsagePill } = await import('../src/client/usage.js');
  t.after(unmountAll); const none = rejections(t);
  // The rows the pill asks for, each by the words it asks for them; as no language is loaded here, each is its own key.
  const rowNames = value => mount(UsagePill, { state: value }, newHooks()).props.rows.map(([name]) => name);
  const names = rowNames(state);
  assert.ok(names.includes('stats.input'), `the tokens that were reported are listed among ${names.join(' | ')}`);
  assert.ok(!names.includes('stats.sessionCost'), 'the native usage dialog has no cost row');
  // A cost in the usage report changes nothing: it is not one of the native usage-dialog rows.
  assert.deepEqual(rowNames({ ...state, usage: { ...state.usage, cost: { amount: 0, currency: 'USD' } } }), names);
  await none();
});

test('only the attachments the Agent did not report it can take are taken off a refused draft; a pasted text always stays', async t => {
  const { ComposerSession } = await import('../src/client/composer-session.js');
  t.after(unmountAll); const none = rejections(t);
  const files = [
    { id: 'a', path: 'notes.txt', name: 'notes.txt' },                                       // a file of the workspace, by its path
    { id: 'b', name: 'big.bin', mimeType: 'application/octet-stream', type: 'file_upload', uploadId: 'b' }, // one to be uploaded, then sent by its path
    { id: 'c', name: 'shot.png', mimeType: 'image/png', type: 'image', data: 'AA==' },        // an image
    { id: 'd', name: 'pasted.txt', mimeType: 'text/plain', text: 'pasted words' }];           // a text, pasted into the message
  const refused = report => { const composer = new ComposerSession('s', { getItem: () => null, setItem() {} }); composer.setAttachments(files);
    return { taken: composer.dropUnsupported({ promptCapabilities: report }), left: composer.getSnapshot().attachments.map(file => file.id).join('') }; };
  // As Hermes reports itself: images and no embedded context.
  assert.deepEqual(refused({ image: true }), { taken: true, left: 'cd' });
  // An Agent that reports both takes everything: nothing is taken off, and it is said that nothing was.
  assert.deepEqual(refused({ image: true, embeddedContext: true }), { taken: false, left: 'abcd' });
  // An Agent that reported nothing of what it takes: the pasted text is all that goes.
  assert.deepEqual(refused({}), { taken: true, left: 'd' });
  assert.deepEqual(refused(undefined), { taken: true, left: 'd' });
  // The sentence the refusal is said in, in each language.
  assert.equal(word('zh', 'acp.attachmentUnsupported'), '当前 Agent 不支持此附件类型。');
  assert.equal(word('en', 'acp.attachmentUnsupported'), 'This agent does not support this attachment type.');
  await none();
});

test('a queued message of a running Hermes turn cannot be sent into the turn, and the row says it goes after the turn', async t => {
  const { NativeQueueView } = await import('../src/client/native-queue-view.js');
  // As the conversation passes them (chat.js): no steering capability was reported, so "Send now" is not offered while the turn runs.
  const running = true, canSendNow = false;
  t.after(unmountAll); const none = rejections(t);
  for (const [lang, words] of [['zh', base.default], ['en', en]]) {
    const t2 = (key, params) => (words[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params?.[name]));
    const tree = mount(NativeQueueView, { items: [{ requestId: 'r1', text: 'and then this' }], disabled: false, canSendNow, sendNowReason: running ? '' : 'acp.queueSendNowNoTurn',
      onRemove() {}, onEdit() {}, onSendNow() {}, t: t2 }, newHooks());
    // The disabled control's hover text is one sentence saying what becomes of the message and why; the app's own is one sentence too (QueueDock.tsx:329).
    const sendNow = nodes(tree, node => node.type === 'button' && node.props?.title === words['acp.queueSendNowUnsupportedShort'])[0];
    assert.ok(sendNow, `${lang}: the row names, in one sentence, why it cannot be sent now and when it is sent instead`);
    assert.equal(sendNow.props.disabled, true);
    assert.match(words['acp.queueSendNowUnsupportedShort'], lang === 'zh' ? /本轮结束后发送/ : /sent after this turn/);
    assert.equal(sendNow.props['aria-label'], words['acp.queueSendNowUnsupportedShort'], 'and its accessible name is the same sentence');
    assert.match(words['acp.queueSendNowUnsupported'], lang === 'zh' ? /不会中断当前 turn/ : /not interrupted/, 'the full explanation keeps its further clauses, for the failure row\'s hover text');
  }
  await none();
});

test('a title is shown only once the Agent reports one', async () => {
  const { initialState, reduceEvent } = await import('../src/client/events.js');
  let seq = 0;
  const at = (state, event) => reduceEvent(state, { ...event, seq: ++seq, generation: 'g', sessionId: 's', dshSessionId: 'd' });
  // Hermes does not declare that a title can be set; until it reports one, the page holds none.
  let state = at(initialState(), { type: 'session', session: { id: 'acp_1', agent: 'hermes', agentLabel: 'Hermes', capabilities: { promptCapabilities: { image: true } } } });
  assert.ok(!state.title, `no title before one is reported (${JSON.stringify(state.title)})`);
  state = at(state, { type: 'stop', stopReason: 'end_turn', turnId: 't1' });
  assert.ok(!state.title, 'a finished turn invents no title');
  state = at(state, { type: 'session_info', title: 'Reply with the single word pong' });
  assert.equal(state.title, 'Reply with the single word pong', 'the title the Agent itself reported');
});

test('one plain sentence says a first start may be long, for the one Agent whose catalog entry says so and in both languages; no other Agent has it', async () => {
  const { slowStartNote, messages } = await import('../src/client/status.js');
  assert.deepEqual(messages.zh['status.slowStart'], 'Hermes 在一台主机上第一次启动可能需要几分钟。');
  assert.deepEqual(messages.en['status.slowStart'], "Hermes' first start on a host can take a few minutes.");
  assert.equal(slowStartNote('hermes', key => key), 'status.slowStart');
  // The sentence is the catalog's doing: an entry without `startTimeoutMs` has none, whatever its name.
  for (const agent of [...catalog.ACP_AGENT_IDS.filter(agent => agent !== 'hermes'), 'unknown', undefined]) {
    assert.equal(catalog.ACP_AGENTS[agent]?.startTimeoutMs, undefined, `${agent}: no long start is declared`);
    assert.equal(slowStartNote(agent, key => key), '', `${agent}: no sentence`);
  }
});

test('the sentence for a side conversation that cannot be opened while its conversation answers is said in both languages', async () => {
  const { sideChatMessages } = await import('../src/client/side-chat.js');
  const messages = sideChatMessages;
  assert.equal(messages.zh['side.failed.busy'], 'Hermes 正在回答，这一轮结束后才能打开侧边对话。');
  assert.equal(messages.en['side.failed.busy'], 'Hermes is answering; the side conversation can be opened once this turn has ended.');
});

test('Hermes\' mark is the official picture of the site\'s logo, small and in its own colours: the stylesheet names it for each theme, writes no colour of its own, and the published bundle carries it', async () => {
  const { readFileSync } = await import('node:fs');
  const { inflateSync } = await import('node:zlib');
  const asset = name => new URL(`../src/client/assets/${name}`, import.meta.url);
  // Reads an 8-bit RGBA PNG that is not interlaced, pixel by pixel, as the picture's own bytes state them.
  const pixels = file => {
    const bytes = readFileSync(file); let at = 8, width, height; const data = [];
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
    return { width, height, bytes, rows };
  };
  // The page draws a mark in a 14 px box; 56 px is the same picture at four times that.
  for (const [name, colour, theme] of [['hermes-logo.png', [0, 0, 0], 'light'], ['hermes-logo-dark.png', [255, 255, 255], 'dark']]) {
    const picture = pixels(asset(name));
    assert.deepEqual([picture.width, picture.height], [56, 56], `${name}: the size the page's mark needs, and no more`);
    assert.ok(picture.bytes.length < 4096, `${name}: a few kilobytes — ${picture.bytes.length} bytes`);
    const seen = new Set(); let drawn = 0;
    for (const line of picture.rows) for (let x = 0; x < line.length; x += 4) if (line[x + 3] > 0) { drawn++; seen.add(`${line[x]},${line[x + 1]},${line[x + 2]}`); }
    assert.deepEqual([...seen], [colour.join(',')], `${name}: every pixel drawn is of one colour, the site's figure in the ${theme} theme`);
    assert.ok(drawn > picture.width * picture.height / 4 && drawn < picture.width * picture.height * 3 / 4, `${name}: a figure with a transparent ground about it`);
  }
  // What the stylesheet says: the light picture in the rule of the mark, the dark picture in the rule for the dark theme alone.
  const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8');
  const baseSelector = '[data-rssh-mark="image"]';
  const base = new RegExp(`(?:^|\\})(${baseSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\})`, 'm').exec(css);
  assert.ok(base, 'the stylesheet has a rule for a mark that is a picture');
  assert.match(base[1], /background: none;/, 'no colour of the page is painted under any picture');
  assert.match(base[1], /opacity: 1;/, 'and every picture is shown as it is, not made faint');
  const selector = '[data-rssh-mark="image"][data-rssh-agent="hermes"]';
  const rule = new RegExp(`(?:^|\\})(${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\})`, 'm').exec(css);
  assert.ok(rule, 'Hermes has its own rule for its picture');
  const [, lightText] = rule;
  assert.match(lightText, /background-image: url\('\.\/assets\/hermes-logo\.png'\)/); assert.doesNotMatch(lightText, /logo-dark/);
  const dark = new RegExp(`@media \\(prefers-color-scheme: dark\\) \\{ ${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{ background-image: url\\('\\.\\/assets\\/hermes-logo-dark\\.png'\\); \\} \\}`).exec(css);
  assert.ok(dark, 'and the dark picture only under the condition under which the app\'s own colours turn dark');
  assert.equal(css.split('hermes-logo-dark.png').length - 1, 1, 'the dark picture is named once, there');
  assert.doesNotMatch(lightText + dark[0], /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\b(white|black)\b/i, 'no colour is written outside the pictures');
  // And the published bundle: both pictures inside it, by the build that inlines them, and no file path left behind.
  const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const name of ['hermes-logo.png', 'hermes-logo-dark.png']) {
    assert.ok(bundle.includes(`data:image/png;base64,${readFileSync(asset(name)).toString('base64')}`), `${name} is carried inside the published bundle`);
    assert.equal(bundle.includes(`assets/${name}`), false, 'and no path is left that the published package could not serve');
  }
});

test('the mark a control of the page draws for an Agent is the one the session list shows: a one-colour mask for Codex, Pi and TRAE, the official pictures for Claude and Hermes, and none for what is no Agent', async () => {
  const { AgentMark } = await import('../src/client/agent-mark.js');
  const { agentMask } = await import('../src/client/agent-icon.js');
  for (const agent of ['codex', 'pi', 'traecli']) {
    const mark = mount(AgentMark, { agent });
    assert.equal(mark.type, 'span', agent); assert.equal(mark.props.className, 'rssh-agent-mark', agent);
    assert.equal(mark.props['data-rssh-mark'], 'mask', agent); assert.equal(mark.props['aria-hidden'], 'true', agent, 'the mark says nothing to what reads the page');
    assert.equal(mark.props.style.maskImage, agentMask(agent), agent); assert.equal(mark.props.style.WebkitMaskImage, agentMask(agent), agent);
  }
  const claude = mount(AgentMark, { agent: 'claude' });
  assert.equal(claude.type, 'span'); assert.equal(claude.props.className, 'rssh-agent-mark');
  assert.equal(claude.props['data-rssh-mark'], 'image', 'Claude\'s mark is the official App icon picture, never a mask'); assert.equal(claude.props['data-rssh-agent'], 'claude', 'drawn by the rule of its own Agent'); assert.equal(claude.props.style, undefined); assert.equal(claude.props['aria-hidden'], 'true');
  const picture = mount(AgentMark, { agent: 'hermes' });
  assert.equal(picture.type, 'span'); assert.equal(picture.props.className, 'rssh-agent-mark');
  assert.equal(picture.props['data-rssh-mark'], 'image', 'Hermes\' mark is the picture, never a mask'); assert.equal(picture.props['data-rssh-agent'], 'hermes', 'drawn by the rule of its own Agent'); assert.equal(picture.props.style, undefined); assert.equal(picture.props['aria-hidden'], 'true');
  for (const none of ['', 'not-an-agent', undefined]) assert.equal(mount(AgentMark, { agent: none }), null, 'nothing is drawn in the place of a mark there is not');
  // Where the stylesheet gives the mark its box, it writes no colour of its own.
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8');
  const box = /^\.rssh-agent-mark \{([^}]*)\}$/m.exec(css);
  assert.ok(box, 'the mark has a box of its own where a control sets it straight in its row');
  assert.match(box[1], /width: 16px; height: 16px;/, 'the size of the icon it takes the place of in the trigger');
  assert.match(box[1], /background: currentColor;/, 'and the colour of the text about it');
  assert.match(css, /\.rssh-native-menu-item-icon > \.rssh-agent-mark \{ width: 100%; height: 100%; \}/, 'in a menu row it fills the box the app gives an icon');
  assert.equal(css.split('hermes-logo.png').length - 1, 1, 'the light picture is named once, for every place a mark is drawn');
  assert.equal(css.split('hermes-logo-dark.png').length - 1, 1, 'and the dark picture once');
  assert.equal(css.split('claude-mark.png').length - 1, 1, 'the Claude App icon picture is named once too');
});

test('while a Hermes session is being created the page keeps waiting: nothing gives up or fails before the Host answers', async t => {
  const { SessionClient } = await import('../src/client/session.js');
  // The page's own clock, moved by hand: the start takes 13 to 22 s on the owner's machines, minutes the first time on one.
  let now = 0, next = 0; const timers = new Map();
  const setTimeout = (fn, ms) => { timers.set(++next, { fn, at: now + ms }); return next; };
  const clearTimeout = id => timers.delete(id);
  const advance = ms => { now += ms; for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn(); } };
  const calls = []; let answer;
  const client = new SessionClient({ sessionId: 'd1', backend: { type: 'hermes', permission: 'default' } }, {
    api: (method, args, signal) => new Promise(resolve => { calls.push({ method, signal }); if (method !== 'acpStart') resolve({ ok: true, events: [], cursor: { generation: 'g', seq: 0 } }); else answer = resolve; }),
    stream: () => new Promise(() => {}), setTimeout, clearTimeout });
  t.after(() => client.dispose());
  const pending = client.ensureConnected();
  await settle();
  assert.deepEqual(calls.map(call => call.method), ['acpStart'], 'one start is asked for');
  let waited = 0;
  for (const seconds of [5, 17, 43, 54]) {
    advance(seconds * 1000); waited += seconds;
    const state = client.getSnapshot();
    assert.equal(state.loading, true, `${waited}s: still starting`);
    assert.equal(state.connecting, true, `${waited}s: still connecting`);
    assert.ok(!state.failure, `${waited}s: no failure`);
    assert.equal(state.error, '', `${waited}s: nothing is said to be wrong`);
    assert.equal(calls[0].signal.aborted, false, `${waited}s: the request is not given up`);
  }
  // The Host answers when it is ready, and the page goes on from there.
  answer({ ok: true, session: { id: 'acp_1', agent: 'hermes', agentLabel: 'Hermes', status: 'running', busy: false, pendingTurns: 0, pendingPermissions: [], pendingElicitations: [], cursor: { generation: 'g', seq: 0 } } });
  await pending; await settle();
  const state = client.getSnapshot();
  assert.equal(state.loading, false); assert.equal(state.connecting, false); assert.equal(state.failure ?? null, null);
  assert.equal(state.binding.agent, 'hermes');
});
