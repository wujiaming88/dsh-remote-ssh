// Two surfaces of one conversation — its side chat and its files — are shown
// beside each other when the right sidebar has room for two columns, instead of
// one taking the other's place. A person who asks a question beside a file, or
// opens the file an answer names, wants to see both; and a side chat that is
// hidden is released, and has to be resumed when its panel returns
// (docs/SIDE_CHAT.md, rule 5). What "room" is, is written here and nowhere else.

/** The narrowest column in which a side chat or a file is still worth reading. */
export const SIDE_BY_SIDE_COLUMN = 360;

/** The sidebar of the Session on screen, when it is open; null otherwise. */
export function openSidebar(doc) {
  return doc?.querySelector('[data-sidebar-right-session][data-sidebar-right-open]') || null;
}

/** Whether an element is on screen now. An element that is not laid out has no boxes. */
export function isShown(element) {
  return !!element && element.getClientRects().length > 0;
}

/**
 * The width a sidebar needs before its one column is split in two.
 * @returns the width in pixels
 */
export function sideBySideWidth(column = SIDE_BY_SIDE_COLUMN) {
  return 2 * column;
}

/**
 * How a surface is opened in the right sidebar.
 * @param sidebar  the open sidebar's root element, or null
 * @param showing  the element of the other surface, if it is the one showing now
 * @returns options for `sidebarRight.openTab(kind, options)`
 */
export function surfaceOptions({ sidebar, showing, column = SIDE_BY_SIDE_COLUMN }) {
  // Beside the other surface when there is room for both; otherwise the app
  // shows one at a time, as it does without this plugin.
  if (isShown(showing) && (sidebar?.clientWidth || 0) >= sideBySideWidth(column)) return { preferNewPane: true };
  return {};
}

/**
 * Opens a surface of the conversation in the right sidebar.
 * @param sidebarRight  the app's right sidebar
 * @param kind          the tab to open
 * @param sidebar       the open sidebar's root element, or null
 * @param beside        the element of the other surface: the surface is opened beside it when there is room
 * @param params        what the tab is opened with, if anything
 */
export function openSurface(sidebarRight, kind, { sidebar, beside, params }) {
  const options = surfaceOptions({ sidebar, showing: beside });
  sidebarRight.openTab(kind, params ? { params, ...options } : options);
}

/**
 * What the header's folder button does in a conversation of this plugin. The
 * app's own button folds the sidebar when the files are what it shows, and shows
 * them otherwise. Here the files are shown beside a side chat when there is room,
 * rather than in its place; and the sidebar is folded only when the files are all
 * it shows, because folding it would take a side chat off the screen, to be
 * released and resumed on its return. Beside a side chat, the way to remove the
 * files is to close their tab.
 * @param sidebarRight  the app's right sidebar
 * @param files         the element of the files surface, if it is mounted
 * @param sidebar       the open sidebar's root element, or null
 * @param beside        the element of the side chat, if it is mounted
 */
export function toggleFiles(sidebarRight, { files, sidebar, beside }) {
  if (!sidebarRight.isExpanded()) return openSurface(sidebarRight, 'remote-files', { sidebar, beside });
  if (isShown(files)) return isShown(beside) ? undefined : sidebarRight.toggleExpanded();
  return openSurface(sidebarRight, 'remote-files', { sidebar, beside });
}
