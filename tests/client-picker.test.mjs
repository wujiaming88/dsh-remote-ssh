import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { transform } from 'esbuild';
import { pickerScrollTop } from '../src/client/picker.js';
import { acpCommandGroups } from '../src/client/presentation.js';

const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8');
const chat = readFileSync(new URL('../src/client/chat.js', import.meta.url), 'utf8');
const ast = parse(chat, { ecmaVersion: 'latest', sourceType: 'module' });
function declarations(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(escaped + '\\s*\\{([^}]+)\\}'));
  assert.ok(match, selector);
  return Object.fromEntries(match[1].split(';').map(value => value.trim()).filter(Boolean).map(value => {
    const colon = value.indexOf(':'); return [value.slice(0, colon).trim(), value.slice(colon + 1).trim()];
  }));
}
function walk(node, visitor) {
  if (!node || typeof node !== 'object') return;
  visitor(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(item => walk(item, visitor));
    else if (value && typeof value === 'object') walk(value, visitor);
  }
}

test('the slash menu row has the native metrics AND the box model they assume', () => {
  // MenuView.module.css .item: min-height 34px, padding 6px 8px. Those numbers
  // are a 34px row only under border-box, which the native shell sets globally.
  // This stylesheet has no such reset: under content-box the same numbers made a
  // 46px row (seen in the GUI: 92 screenshot px at 2x). The file panel's row
  // already declares border-box for the same reason; the command rows must too.
  const row = declarations('.rssh-cmd-item');
  assert.equal(row['min-height'], '34px');
  assert.equal(row.padding, '6px 8px');
  assert.equal(row.gap, '6px');
  assert.equal(row['font-size'], '13px');
  assert.equal(row['line-height'], '20px');
  assert.equal(row['border-radius'], 'var(--dsw-radius-md)');
  assert.ok(css.includes('.rssh-cmd-menu *'), 'the box model is set on every row');
  const reset = /\.rssh-cmd-menu \*,\s*\.rssh-cmd-menu\s*\{([^}]*)\}/.exec(css);
  assert.ok(reset, 'the box-model rule');
  assert.match(reset[1], /box-sizing:\s*border-box/);
  // …so the row is 34px tall in total, and the section title 23px.
  const title = declarations('.rssh-cmd-section-title');
  assert.equal(title['min-height'], '23px');
  assert.equal(title.padding, '5px 8px 2px');
  assert.equal(title['font-size'], '11px');
  assert.equal(title['font-weight'], '500');
  // right-aligned, one line, tertiary: the description never wraps under the name
  const detail = declarations('.rssh-cmd-item-detail');
  assert.equal(detail['text-align'], 'right');
  assert.equal(detail['white-space'], 'nowrap');
  assert.equal(detail['text-overflow'], 'ellipsis');
  assert.equal(detail['font-size'], '12px');
  assert.equal(detail.flex, '1');
  const alias = declarations('.rssh-cmd-item-alias');
  assert.equal(alias['white-space'], 'nowrap');
  assert.equal(alias['font-size'], '12px');
  assert.equal(alias['max-width'], '20%');
  const icon = declarations('.rssh-cmd-item-icon');
  assert.equal(icon.width, '14px');
  assert.equal(icon.height, '14px');
});

test('candidate rows cannot shrink into adjacent long descriptions', () => {
  const row = declarations('.ra-acp-cmd-row');
  assert.equal(row.flex, '0 0 auto');
  assert.equal(row.height, 'auto');
  assert.equal(row['min-height'], '30px');
  assert.equal(row['justify-content'], 'flex-start');
  assert.equal(row['align-items'], 'flex-start');
  assert.equal(row['box-sizing'], 'border-box');
  assert.equal(row['font-size'], '13px');
  assert.equal(row['line-height'], '20px');
  assert.equal(row.overflow, 'hidden');
  const panel = declarations('.ra-acp-cmd-panel');
  assert.equal(panel['overflow-y'], 'auto');
  assert.equal(panel['overflow-x'], 'hidden');
  assert.equal(panel['min-height'], '0');
  assert.equal(panel.position, 'relative');
  assert.equal(panel['box-sizing'], 'border-box');
});
test('multiline slash and file candidates avoid fixed-height generic Button classes', () => {
  const rows = [];
  walk(ast, node => {
    if (node.type !== 'CallExpression' || node.callee.name !== 'h' || node.arguments[1]?.type !== 'ObjectExpression') return;
    const props = node.arguments[1].properties;
    const name = props.find(property => property.key?.name === 'className')?.value;
    if (name?.left?.value === 'ra-acp-cmd-row') rows.push(node);
  });
  assert.equal(rows.length, 1);
  const row = rows[0], props = new Map(row.arguments[1].properties.map(property => [property.key.name, property.value]));
  assert.equal(row.arguments[0].value, 'button');
  assert.equal(props.get('type').value, 'button');
  assert.equal(props.has('size'), false);
  assert.equal(props.has('variant'), false);
  assert.ok(props.has('title'));
  // The button is now the file panel's alone. Commands moved to CommandMenu
  // (command-menu.js), whose rows handle mousedown so the composer keeps focus,
  // as the native MenuView does; so the button no longer branches between the
  // two, and each picker keeps its own handler.
  assert.equal(props.get('onClick').body.callee.name, 'chooseFile');
  // …and the command rows are in the menu, with the focus-keeping gesture.
  const menu = readFileSync(new URL('../src/client/command-menu.js', import.meta.url), 'utf8');
  assert.match(menu, /onMouseDown: event => \{ event\.preventDefault\(\); onPick\(command\); \}/);
  assert.doesNotMatch(menu, /\bonClick\b/);
});
test('standalone picker buttons retain an inset visible keyboard focus ring', async () => {
  const focus = declarations('.ra-acp-cmd-row:focus-visible');
  assert.equal(focus.outline, '2px solid var(--dsw-alias-state-business-primary)');
  assert.equal(focus['outline-offset'], '-2px');
  assert.equal((await transform(css, {loader:'css'})).warnings.length, 0);
});
test('names ellipsize and descriptions have a bounded two-line footprint', () => {
  const name = declarations('.ra-acp-cmd-label');
  assert.equal(name['white-space'], 'nowrap');
  assert.equal(name['text-overflow'], 'ellipsis');
  assert.equal(name.overflow, 'hidden');
  const description = declarations('.ra-acp-cmd-description');
  assert.equal(description.flex, 'none');
  assert.equal(description['-webkit-line-clamp'], '2');
  assert.equal(description['line-height'], '16px');
  assert.equal(description['max-height'], '32px');
  assert.equal(description.overflow, 'hidden');
  assert.equal(description['overflow-wrap'], 'anywhere');
});
test('row labels and descriptions have explicit text containers, with full description retained', () => {
  const tags = new Map();
  walk(ast, node => {
    if (node.type !== 'CallExpression' || node.callee.name !== 'h' || node.arguments[1]?.type !== 'ObjectExpression') return;
    const name = node.arguments[1].properties.find(property => property.key?.name === 'className')?.value.value;
    if (name) tags.set(name, node.arguments[0].value);
  });
  assert.equal(tags.get('ra-acp-cmd-heading'), 'span');
  assert.equal(tags.get('ra-acp-cmd-label'), 'span');
  assert.equal(tags.get('ra-acp-cmd-description'), 'small');
  assert.match(chat, /title: value\.description \|\| value\.path/);
  assert.match(chat, /ref: pickerPanel/);
  assert.doesNotMatch(chat, /scrollIntoView\(/);
});
test('long Unicode skill descriptions are not modified or truncated as command data', () => {
  const description = '中文说明，mixed English and Unicode 😀 '.repeat(100);
  const command = { name: 'example', description };
  const group = acpCommandGroups([command], '中文');
  assert.equal(group.flatMap(value => value.items)[0].description, description);
});
test('keyboard scrolling is bounded to the picker geometry', () => {
  assert.equal(pickerScrollTop({ scrollTop: 0, height: 300, itemTop: 600, itemHeight: 64 }), 364);
  assert.equal(pickerScrollTop({ scrollTop: 400, height: 300, itemTop: 10, itemHeight: 64 }), 10);
  assert.equal(pickerScrollTop({ scrollTop: 100, height: 300, itemTop: 120, itemHeight: 64 }), 100);
  assert.equal(pickerScrollTop({ scrollTop: 0, height: 80, itemTop: 70, itemHeight: 64 }), 54);
  assert.equal(pickerScrollTop({ scrollTop: 8, height: 0, itemTop: 70, itemHeight: 64 }), 8);
});
