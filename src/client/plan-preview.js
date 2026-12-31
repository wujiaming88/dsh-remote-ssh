// Live plan content for the right-sidebar preview. The sidebar tab receives
// only the plan's stable preview key; the transcript keeps this store in sync
// as plan_update / plan_removed arrive, so an open preview follows the plan.
const previews = new Map();
const listeners = new Set();
let opener = null;

export function planPreviewKey(item) {
  return JSON.stringify([item?.sessionId || '', item?.parentToolCallId || '', item?.planId || '']);
}

function planTitle(item) {
  const content = String(item?.content || '');
  const heading = /^#{1,6}[ \t]+(.+)$/m.exec(content);
  return heading ? heading[1].trim() : '';
}

function snapshot(item) {
  const entries = Array.isArray(item?.entries)
    ? item.entries.map(entry => ({ content: String(entry?.content || ''), priority: String(entry?.priority || 'medium'), status: String(entry?.status || 'pending') }))
    : [];
  const content = String(item?.content || '');
  return {
    key: planPreviewKey(item),
    sessionId: item?.sessionId || '',
    planId: item?.planId || '',
    planType: String(item?.planType || (content ? 'markdown' : 'items')),
    entries,
    content,
    path: item?.path ? String(item.path) : '',
    title: planTitle(item),
    removed: item?.removed === true,
  };
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function publish(next) {
  const previous = previews.get(next.key);
  if (previous && same(previous, next)) return false;
  previews.set(next.key, next);
  for (const listener of listeners) listener();
  return true;
}

/** Keep every loaded plan's latest snapshot for the sidebar preview. */
export function syncPlanPreviews(items) {
  for (const item of items || []) {
    if (item?.type === 'plan') publish(snapshot(item));
  }
}

export function setPlanPreview(item) {
  if (!item) return null;
  const next = snapshot(item);
  publish(next);
  return next.key;
}

export function getPlanPreview(key) {
  return previews.get(key);
}

export function subscribePlanPreviews(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Install the sidebar opener once for this plugin; returns its disposer. */
export function installPlanPreviewOpener(fn) {
  opener = typeof fn === 'function' ? fn : null;
  return () => { if (opener === fn) opener = null; };
}

export function openPlanPreview(item) {
  if (!item) return;
  const key = setPlanPreview(item);
  if (opener) opener(key, item);
}
