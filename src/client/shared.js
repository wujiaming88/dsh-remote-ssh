import React from 'react';
import { createUi } from './ui.js';
export {api,stream,formatError,responseError} from './api.js';

import {NativeIcon} from './native-icons.js';
export {NativeIcon};
export const h = React.createElement;
export const ui = createUi(React);
export const NAMESPACE = 'dsh-remote-ssh';
export const locale = {
  t: key => key,
  subscribe: () => () => {},
  getSnapshot: () => 0,
};
export function useT() {
  React.useSyncExternalStore(locale.subscribe, locale.getSnapshot, locale.getSnapshot);
  return locale.t;
}



// One modern JSON contract. Network failures are data so forms retain user input.




// `note`, when there is one, is a plain sentence drawn as the last row of the open menu, under the choices; it is not a choice.
export function Select({ label, value, options, onChange, disabled, icon, className = '', align = 'end', note, showLabel = false }) {
  const [open, setOpen] = React.useState(false);
  const selected = options.find(option => option.id === value);
  const selectedLabel = selected?.label || value || '';
  const shown = showLabel ? `${label}: ${selectedLabel}` : (selected?.label || value || label);
  const title = note ? `${label}: ${selectedLabel} — ${note}` : `${label}: ${selectedLabel}`;
  const menuOptions = options.map(option => option.menuLabel ? { ...option, label: option.menuLabel } : option);
  return h(ui.Menu, {
    open, items: note ? [...menuOptions, {id: '__note-rule', type: 'separator'}, {id: '__note', type: 'note', label: note}] : menuOptions, selectedId: value, align,
    onClose: () => setOpen(false),
    onSelect: id => { setOpen(false); onChange(id); },
    anchor: h(ui.Button, { variant: 'ghost', size: 'sm', disabled,
      className: `rssh-selector ${className}`.trim(), 'aria-label': `${label}: ${selectedLabel}`,
      title, onClick: () => setOpen(current => !current) },
    icon, h('span', {className:'rssh-selector-label'}, shown), h(ui.IconChevronDownOutlineRegular, { size: 14 })),
  });
}
// The mark of an entry: a folder — closed when the tree shows it closed, otherwise open — or the type of the file.
export function FileGlyph({ directory, name, open }) {
  return directory ? (open === false ? h(NativeIcon, { name: 'folder-close', size: 16 }) : h(ui.IconFolderOpenOutline16, { size: 16 })) : h(ui.FileTypeIcon, { path: name, size: 16 });
}
