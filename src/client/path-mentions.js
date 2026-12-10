// A path the Agent writes in the text of a reply, in back ticks, opens a file only when the conversation itself has already reported
// that path — exactly, as it was reported: never by a matching end of the path, nor by a guessed folder.
//
// What a conversation holds as reported paths is what its tools named in structured locations (`locations`), the same evidence by
// which a tool's own file button opens a file. The changes Git reported and the files of the tree are kept by the page of the files,
// out of the conversation's reach, so they are not among them: no list of reported paths is made up here to link more.
import React from 'react';
import {h} from './shared.js';

/** Every path the conversation reported — each path a tool named in a structured location — exactly as it was named. */
export function reportedToolPaths(items) {
  const paths = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    for (const location of Array.isArray(item?.tool?.locations) ? item.tool.locations : []) {
      if (location && typeof location.path === 'string' && location.path) paths.add(location.path);
    }
  }
  return paths;
}

/** The path a piece of text in back ticks names, when the conversation reported exactly that path; `undefined` for any other. */
export function reportedPath(code, reported) {
  return typeof code === 'string' && reported.has(code) ? code : undefined;
}

/**
 * A path in back ticks in the text of a reply that the conversation reported: still code, and a way to the file, which opens as the
 * file of a tool's row does. Where it cannot be opened — it lies outside the workspace — that is said beside it, as a tool's row
 * says it; a failure of the opening is said there too.
 */
export function PathMention({path, openFile, t}) {
  const [unopened, setUnopened] = React.useState(false), [failure, setFailure] = React.useState('');
  return h(React.Fragment, null,
    h('code', {className: 'rssh-path-mention'},
      h('button', {type: 'button', className: 'rssh-path-mention-link', title: path,
        onClick: async event => {
          event.stopPropagation(); setUnopened(false); setFailure('');
          let outcome;
          try { outcome = await openFile(path); } catch (error) { setFailure(String(error?.message || error)); return; }
          if (outcome === 'outside') setUnopened(true);
        }}, path)),
    unopened ? h('span', {className: 'rssh-path-mention-note', role: 'status'}, t('acp.pathOutsideWorkspace') + t('acp.pathOutsideWorkspaceWhy')) : null,
    failure ? h('span', {className: 'rssh-path-mention-note', role: 'alert'}, t('acp.openOutputFailed') + failure) : null);
}
