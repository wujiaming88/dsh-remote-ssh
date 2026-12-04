/**
 * The composer's slash menu, shaped like the native one (DSH 0.2.2-rc.5,
 * dsh-client-ui-input-trigger/src/client/MenuView.tsx and MenuView.module.css).
 *
 * A row reads icon, name, the full command name as a grey alias when it
 * differs, then the description right-aligned on one line. Rows are grouped
 * under a section title, but only for an agent whose own vocabulary says
 * which commands are skills (see presentation.js): Claude Code and any unknown
 * agent get one unsectioned list, exactly as they present themselves.
 *
 * Two behaviours are copied rather than reinvented, both from MenuView:
 *  - rows handle mousedown and prevent its default, so focus never leaves the
 *    textarea (the combobox pattern);
 *  - the highlight follows mousemove, not mouseenter, so a pointer resting on
 *    the list does not steal the highlight back while the reader scrolls with
 *    the keyboard.
 *
 * What is NOT copied, because the remote side reports nothing to fill it:
 * the native menu's localized titles (an agent sends one name), its per-row
 * semantic icons (no agent reports one), its Add section and its drill-down
 * (input.hint is null on most commands). A description is never rewritten;
 * it is kept whole in the title attribute and only ellipsized by CSS.
 */
import React from 'react';
import { h, NativeIcon } from './shared.js';
import { acpCommandFace, acpCommandName, acpCommandSectioned } from './presentation.js';

// One glyph per section, as the native menu gives each of its built-ins one —
// but only where there IS a section. An unsectioned list mixes built-ins with
// skills (Claude Code), so no single glyph would be true of every row and none
// is drawn. Nothing per row either: no agent reports an icon, and inventing 142
// of them would be a guess.
//
// The skill section uses the native menu's own skill glyph. DSH ships no glyph
// for "a command" as such — its menu gives each built-in a thing of its own — so
// the command section takes Radix Icons' lightning bolt (the one open-source
// icon here; see its note in native-icons.js and THIRD_PARTY_NOTICES.md). It was
// chosen over the DSH terminal prompt, whose underscore sat on the name's
// baseline and read as part of it.
const SECTION_ICON = { builtin: 'command', skill: 'skill' };
const SECTION_TITLE_KEY = { builtin: 'acp.sectionCommands', skill: 'acp.sectionSkills' };

function sectionTitle(section, t) {
  const key = SECTION_TITLE_KEY[section];
  return key ? t(key) : '';
}

function SectionTitle({ text }) {
  return h('div', { className: 'rssh-cmd-section-title', role: 'presentation' }, text);
}

function CommandRow({ command, agent, section, sectioned, index, active, onPick, onHover }) {
  const face = acpCommandFace(command, agent);
  return h('div', {
    key: acpCommandName(command),
    role: 'option',
    id: `rssh-cmd-option-${index}`,
    'aria-selected': active,
    'data-index': index,
    className: 'rssh-cmd-item' + (active ? ' rssh-cmd-item-active' : ''),
    // mousedown, not click: the composer keeps focus (MenuView.tsx)
    onMouseDown: event => { event.preventDefault(); onPick(command); },
    onMouseMove: () => onHover(index),
    title: face.description || acpCommandName(command),
  },
  sectioned ? h('span', { className: 'rssh-cmd-item-icon', 'aria-hidden': 'true' }, h(NativeIcon, { name: SECTION_ICON[section], size: 14 })) : null,
  h('span', { className: 'rssh-cmd-item-name' }, face.name),
  face.alias ? h('span', { className: 'rssh-cmd-item-alias' }, face.alias) : null,
  face.description ? h('span', { className: 'rssh-cmd-item-detail' }, face.description) : null);
}

/**
 * The command menu.
 * @param {object} props
 * @param {object[]} props.groups      sections from acpCommandGroups, in order
 * @param {string}   props.agent       the Session's agent id
 * @param {number}   props.active      index of the highlighted row in the flat list
 * @param {(command) => void} props.onPick
 * @param {(index: number) => void} props.onHover
 * @param {function} props.t
 */
export function CommandMenu({ groups, agent, active, onPick, onHover, t }) {
  const sectioned = acpCommandSectioned(agent);
  let offset = 0;
  return h(React.Fragment, null, groups.map(group => {
    const start = offset;
    offset += group.items.length;
    return h(React.Fragment, { key: group.kind },
      sectioned ? h(SectionTitle, { text: sectionTitle(group.kind, t) }) : null,
      group.items.map((command, position) => h(CommandRow, {
        key: acpCommandName(command), command, agent, section: group.kind, sectioned,
        index: start + position, active: start + position === active, onPick, onHover,
      })));
  }));
}
