/** Icons and title normalization for the plugin's workspace modes. */

/** The glyph a plugin-managed workspace title starts with. Native DSH workspaces have no icon. */
export const WORKSPACE_MODE_ICON = Object.freeze({ 'host-runtime': '✦', remote: '↗' });

/** The text suffix an older build appended to Host Runtime titles. */
const HOST_RUNTIME_SUFFIX = /\s*·\s*Host Runtime\s*$/i;
/** A leading mode glyph, with any spacing after it. */
const MODE_PREFIX = /^(?:[✦↗]\s*)+/;

/** The title without a mode glyph or the old Host Runtime suffix. */
export function workspaceBaseTitle(title) {
  return String(title ?? '').trim().replace(HOST_RUNTIME_SUFFIX, '').trim().replace(MODE_PREFIX, '').trim();
}

/** A workspace title with its mode glyph; native workspaces keep their title as it is. */
export function workspaceModeTitle(mode, title) {
  const base = workspaceBaseTitle(title);
  if (!base) return '';
  const icon = WORKSPACE_MODE_ICON[mode];
  return icon ? `${icon} ${base}` : base;
}
