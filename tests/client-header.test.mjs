import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';

// The header is a component of its own (src/client/conversation-header.js); the conversation's entry hands it what the
// Session reports and what can be done. Both are read here as a contract on how they are joined.
const entry=readFileSync(new URL('../src/client/index.js',import.meta.url),'utf8');
const header=readFileSync(new URL('../src/client/conversation-header.js',import.meta.url),'utf8');

test('remote header begins with its title and retains only the requested right-side controls',()=>{
  parse(entry,{ecmaVersion:'latest',sourceType:'module'});
  parse(header,{ecmaVersion:'latest',sourceType:'module'});
  // The entry draws the header in place of the one it drew itself, and gives it the title, the Session, whether it is on screen, and the app's terminal where the app has one.
  assert.match(entry,/h\(ConversationBar, \{ key: props\.sessionId, title: title \|\| t\('acp\.hero'\), sessionId: props\.sessionId, active: viewing,/);
  assert.match(entry,/useRemoteSessionStatuses: props\.useRemoteSessionStatuses, useSessions: props\.useSessions,/);
  assert.match(entry,/onTerminal: props\.openTerminal, onFiles: props\.toggleFiles,/);
  assert.doesNotMatch(entry,/h\('header', \{ className: 'rssh-conversation-header'/,'the entry no longer draws a header of its own');
  // The header begins with the optional mode icon and the title, is still the area the window is dragged by, and holds no navigation control.
  assert.match(header,/h\('header', \{ className: 'rssh-conversation-header', 'data-window-drag': '' \},\s*modeIcon \? h\('span', \{ className: 'rssh-conversation-mode'/);
  assert.match(header,/h\('span', \{ className: 'rssh-conversation-title', title: title \|\| undefined \}, title\)/);
  assert.match(header,/const modeIcon = mode === 'host-runtime' \? 'sparkle' : mode === 'remote' \? 'external-link' : null;/);
  assert.match(header,/const mode = backend \? \(hostRuntime \? 'host-runtime' : 'remote'\) : undefined;/);
  assert.match(header,/h\(NativeIcon, \{ name: modeIcon, size: 16 \}\)/);
  assert.match(header,/export function NativeModeIcon\(\)/);
  assert.match(entry,/slots\.inject\('conversation\.header\.leading', \(\) => slots\.register\(\{ name: 'conversation\.header\.leading' \}, guarded\(NativeModeIcon\)\)\)/);
  assert.doesNotMatch(header,/toggleNavigation|IconSidebarOutlineRegular|acp\.navigation/);
  // The ways into the workspace, from the left: a terminal only where the app has one, the files, then what the entry gives — a new conversation in the same place.
  // Each is one of the app's own header controls: a compact button with an icon and its name, and no words.
  // The Session's own menu is the last control, where the app's own header keeps it (DSH 0.3.0-rc.1 ConversationSession.tsx:218-224): the app's `contextMenu.button`
  // over the app's `sessionHeader` menu; where the app's factories are not at hand, the plugin's own control opens the same menu through the app's service.
  assert.match(header,/onTerminal \? h\(ui\.Button, \{ size: 'sm', variant: 'ghost', className: 'rssh-header-control', 'aria-label': t\('header\.terminal'\), title: t\('header\.terminal'\)/);
  assert.match(header,/h\(ui\.Button, \{ size: 'sm', variant: 'ghost', className: 'rssh-header-control', 'aria-label': t\('header\.files'\), title: t\('header\.files'\), onClick: onFiles \}/);
  assert.match(header,/\n\s+newSession,\n\s+menuControl\)\);\n\}/,'the actions end with the new conversation and the Session\u2019s menu');
  assert.match(header,/renderFactorySlot\('contextMenu\.button', more\)/,'the menu control is the app\u2019s own, asked of the app\u2019s factories by name');
  assert.match(header,/const more = \{ target: \{ kind: 'sessionHeader', value: \{ sessionId \} \}, label: t\('header\.more'\), size: 'sm' \}/,'for the menu the app\u2019s own header opens, with the app\u2019s own label and size');
  assert.match(header,/typeof openMenu === 'function' \? h\(ui\.Button, \{ size: 'sm', variant: 'ghost', className: 'rssh-header-control', 'aria-label': more\.label, title: more\.label, 'aria-haspopup': 'menu',/,'where the app\u2019s button is not had, the plugin\u2019s own control, one of the header\u2019s icon controls');
  assert.match(header,/openMenu\(more\.target, \{ x: rect\.left, y: rect\.bottom \}\)/,'opens the same menu below itself');
  assert.doesNotMatch(header,/session\.more/,'the control\u2019s words are the app\u2019s (header.more), not a set of its own');
  assert.match(entry,/renderFactorySlot: props\.renderFactorySlot, openMenu: props\.openMenu,\n/,'the entry hands the header the app\u2019s factories and the app\u2019s menu service');
  assert.match(entry,/askInSideChat, notify, openMenu \}\) \}, ConversationEntry\);/,'both given to the page as the app gives it a slot\u2019s props');
  assert.match(entry,/const openMenu = \(target, point\) => ctx\.contextMenus\.open\(target, point\);/,'through the app\u2019s own service');
  const actions=readFileSync(new URL('../src/client/session-actions.js',import.meta.url),'utf8');
  // The Session's actions are registered on the menu the app's own header opens, beside the app's own rows there (tests/client-session-actions.test.mjs).
  assert.match(actions,/ctx\.contextMenus\.register\(\{id:'remote-session\.actions',target:'sessionHeader',order:50,/,'the Session\u2019s actions are registered on the app\u2019s header menu');
  assert.match(actions,/ctx\.contextMenus\.register\(\{id:'remote-session\.terminate',target:'sessionHeader',order:700,/,'with the ending one apart and last');
  assert.doesNotMatch(actions,/remote-agent-session/,'and on no target of the plugin\u2019s own, which nothing opened');
  assert.doesNotMatch(actions,/session\.more/,'and its words for the header control are gone with it');
  assert.doesNotMatch(header,/rssh-header-divider/,'no divider: the app\u2019s own header parts its controls by one gap');
  // The new conversation is started by the app's own mark for it, named as before for what cannot see the mark.
  const newSession=readFileSync(new URL('../src/client/new-session.js',import.meta.url),'utf8');
  assert.match(newSession,/className: 'rssh-header-control', 'aria-label': t\('session\.setup\.new'\)/);
  assert.match(newSession,/h\(NativeIcon, \{ name: 'new-session'/);
  assert.doesNotMatch(newSession,/\}, t\('session\.setup\.new'\)\)/,'the control has no words of its own');
  assert.match(entry,/h\(NewRemoteSession,/);
  assert.match(entry,/beginNavigation: \(\) => ctx\.layout\.beginNavigation\(\)/);
});

test('what the header states is handed to it by functions that leave out whatever was not reported',()=>{
  // No number, name or moment is worked out in the header itself: each comes from the model beside it, or is not drawn.
  for (const name of ['headerStatus','runningSubagents','metricsItems','timeAgo','moment','readingExpiresAt']) assert.match(header,new RegExp('\\b'+name+'\\('),name+' is asked of the model');
  // The state is the app's mark with its word as the mark's name; what is running, each part of the host that was read, and the moment are each an item of their own.
  assert.match(header,/status \? h\('span', \{ className: 'rssh-header-status', role: 'img', 'aria-label': statusLabel, title: statusLabel \},\s*status\.dot \? h\(ui\.StateDot, \{ state: status\.dot \}\) : h\(NativeIcon, \{ name: status\.icon, size: 14 \}\)/);
  assert.match(header,/running\.subagents\.length \? h\(Fact,/);
  assert.match(header,/backgroundCount \? h\(Fact,/);
  assert.match(header,/const agentBackground = Number\.isSafeInteger\(statusEntry\?\.background\)/);
  assert.match(header,/host\.map\(item => h\(Fact, \{ key: item\.key, item: item\.key, icon: item\.icon, title: item\.detail \},\s*h\('span', \{ className: 'rssh-header-fact-name' \}, item\.name\), ' ', h\('span', \{ className: 'rssh-header-fact-value' \}, item\.value\)\)\)/,'each host reading is its name and its value, apart for emphasis');
  assert.match(header,/active \? h\('div', \{ className: 'rssh-header-group', 'data-group': 'time'/);
  // The groups are in one order, each named, and nothing else lies between the title and the actions.
  assert.deepEqual([...header.matchAll(/'data-group': '(state|host|time)'/g)].map(match=>match[1]),['state','host','time']);
  // The host is read only while the conversation is looked at and has something to run on.
  assert.match(header,/useHostMetrics\(\{ sessionId, active: !!\(active && backend\), timing \}\)/);
});

test('the header is laid out on the app’s own measures — one spacing scale, one separator, the app’s title and secondary text, its compact controls — and gives up its facts from the right when it is narrow', () => {
  const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8');
  const rule = selector => { const found = css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}')); assert.ok(found, selector); return found[1].replace(/\s+/g, ' '); };
  // 4 px between an item's icon and its value; 8 px everywhere else: the row, the groups, the actions.
  for (const selector of ['.rssh-conversation-header', '.rssh-header-facts', '.rssh-header-group', '.rssh-header-actions']) assert.match(rule(selector), /[\s;]gap: 8px;/, selector);
  assert.match(rule('.rssh-header-fact'), /[\s;]gap: 4px;/);
  // One separator, a hairline before each group but the first, and no other: no divider among the controls.
  assert.deepEqual(css.match(/::before \{[^}]*\}/g), ["::before { content: ''; flex: none; width: 1px; height: 12px; margin: 0 8px; background: var(--dsw-alias-border-l2); }"]);
  assert.match(css, /\.rssh-header-group \+ \.rssh-header-group:not\(\[data-group='host'\]\)::before/, 'the host capsule is parted by its own surface, the time group by the hairline');
  assert.match(rule(".rssh-header-group[data-group='host']"), /padding: 2px 9px; border-radius: 7px; background: var\(--dsw-alias-interactive-bg-hover\);/,'the host readings sit in one soft capsule');
  assert.match(rule('.rssh-header-fact-name'), /color: var\(--dsw-alias-label-secondary\);/);
  assert.match(rule('.rssh-header-fact-value'), /color: var\(--dsw-alias-label-primary\); font-weight: 500;/,'the value is the stronger part of the pair');
  assert.doesNotMatch(css, /rssh-header-divider/);
  // The app's title style (14px/20px, medium, primary): as wide as the title is up to a maximum, then an ellipsis; never a column of a fixed width.
  const title = rule('.rssh-conversation-title');
  assert.match(title, /flex: 0 1 auto;/); assert.match(title, /min-width: 0;/); assert.match(title, /max-width: 320px;/); assert.match(title, /text-overflow: ellipsis;/);
  assert.doesNotMatch(title, /min-width: 120px|max-width: 40%/);
  // The app's secondary text for the facts, in figures that do not move; they never wrap.
  const facts = rule('.rssh-header-facts');
  assert.match(facts, /font-size: 12px; line-height: 18px;/); assert.match(facts, /color: var\(--dsw-alias-label-secondary\);/);
  assert.match(facts, /font-variant-numeric: tabular-nums;/); assert.match(facts, /white-space: nowrap;/);
  // The room the facts have is their own measure, after the title and the actions have taken theirs.
  assert.match(facts, /container: rssh-header-facts \/ inline-size;/);
  // The app's own header control: its compact button, 28 px square, a 15 px mark in the secondary colour.
  assert.match(rule('.rssh-header-control'), /width: 28px; padding: 0; color: var\(--dsw-alias-label-secondary\);/);
  assert.match(css, /\.rssh-header-control > svg, \.rssh-header-control \.rssh-native-button-icon > svg \{ width: 15px; height: 15px; \}/);
  // The state's mark sits in a slot as wide as its widest mark, in the app's own status colour where it is an icon.
  assert.match(rule('.rssh-header-status'), /width: 16px; height: 18px; color: var\(--dsw-alias-state-idle-primary\);/);
});

test('when the header is too narrow the time is left out first, then the host’s items from the right; what the Agent has running goes last, and the state stays', () => {
  const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8');
  const steps = css.split('\n').filter(line => line.startsWith('@container rssh-header-facts')).map(line => ({
    px: Number(line.match(/\(max-width: (\d+)px\)/)[1]), running: line.includes(':has('),
    leaves: [...new Set([...line.matchAll(/data-(?:group|item)='(\w+)'\](?=, | \{ display: none)/g)].map(match => match[1]))],
  }));
  // In the order of the file: five for a Session with nothing running, five with something running (marked by what they look for), and two for what is left then.
  const [plain, running, rest] = [steps.slice(0, 5), steps.slice(5, 10), steps.slice(10)];
  assert.deepEqual(steps.map(step => step.running), [false, false, false, false, false, true, true, true, true, true, false, false]);
  // Without anything running: the time, the disk, the memory, the latency, and with it the rest of the host — each left out below the room what is shown needs.
  assert.deepEqual(plain.map(step => [step.px, ...step.leaves]), [[575, 'time'], [465, 'disk'], [380, 'memory'], [275, 'latency'], [150, 'host']]);
  // With something running, which takes room of its own and is kept the longest: the same, further out.
  assert.deepEqual(running.map(step => [step.px, ...step.leaves]), [[835, 'time'], [720, 'disk'], [635, 'memory'], [525, 'latency'], [400, 'host']]);
  // And once the host is gone, what is running leaves from the right too; the state's mark is never left out.
  assert.deepEqual(rest.map(step => [step.px, ...step.leaves]), [[270, 'background'], [128, 'subagents', 'background']]);
  assert.equal(steps.some(step => step.leaves.includes('state') || step.px < 128), false);
  // No two rules turn at the same width, so each step can be told from the one before it.
  assert.equal(new Set(steps.map(step => step.px)).size, steps.length);
  assert.ok(running.every((step, index) => step.px > plain[index].px), 'something running needs more room, so each of its thresholds is further out');
});
