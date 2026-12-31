// Header-only projection: body selection, original titles and command fallbacks
// remain the responsibility of toolFlowModel and the expanded details renderer.
import {acpMcpToolArguments} from './presentation.js';
const KIND_PRESENTATIONS = Object.freeze({
  read: ['flow.toolRead', 'read'],
  edit: ['flow.toolEdit', 'edit'],
  search: ['flow.toolSearch', 'search'],
  execute: ['flow.toolExecute', 'terminal'],
  fetch: ['flow.toolFetch', 'read'],
  delete: ['flow.toolDelete', 'trash'],
  move: ['flow.toolMove', 'tool'],
  think: ['flow.toolThink', 'thought'],
  switch_mode: ['flow.toolSwitchMode', 'tool'],
  other: ['flow.toolOther', 'tool'],
});

const text = value => typeof value === 'string' && value.trim() ? value : '';
const canonicalName = value => text(value).toLowerCase().replace(/[\s_-]+/g, '');

// Exact structured tool names across the agents the plugin drives. A name only
// refines a compatible ACP kind, or Claude's exact subagent names that its
// adapter reports as think; a provider that explicitly reports execute is never
// relabelled from a name alone. These produce the native DSH row title, icon and
// summary rule for the same act.
const NAMED_PRESENTATIONS = Object.freeze({
  write: {labelKey: 'flow.toolWrite', icon: 'edit', summaryKind: 'edit', kinds: ['edit', 'other']},
  writefile: {labelKey: 'flow.toolWrite', icon: 'edit', summaryKind: 'edit', kinds: ['edit', 'other']},
  readimage: {labelKey: 'flow.toolReadImage', icon: 'read', summaryKind: 'read', kinds: ['read', 'other']},
  viewimage: {labelKey: 'flow.toolReadImage', icon: 'read', summaryKind: 'read', kinds: ['read', 'other']},
  websearch: {labelKey: 'flow.toolWebSearch', icon: 'search', summaryKind: 'search', kinds: ['fetch', 'search', 'other']},
  webfetch: {labelKey: 'flow.toolFetch', icon: 'read', summaryKind: 'fetch', kinds: ['fetch', 'read', 'other']},
  askuserquestion: {labelKey: 'flow.toolAskQuestion', icon: 'tool', summaryKind: 'other', kinds: ['other']},
  todowrite: {labelKey: 'flow.toolTodo', icon: 'tool', summaryKind: 'other', kinds: ['other']},
  agent: {labelKey: 'flow.toolSubagent', icon: 'agent', summaryKind: 'other', kinds: ['other', 'think']},
  task: {labelKey: 'flow.toolSubagent', icon: 'agent', summaryKind: 'other', kinds: ['other', 'think']},
  subagent: {labelKey: 'flow.toolSubagent', icon: 'agent', summaryKind: 'other', kinds: ['other', 'think']},
});
const firstText = (...values) => values.map(text).find(Boolean) || '';
const joinUnique = values => [...new Set(values.filter(Boolean))].join(' · ');

/**
 * The line a structured location names, for going to it in the file: a whole number from the first line on. A file has no
 * line 0, so a location that names none is shown as it was (`pathLabel`) but goes to no line.
 */
export function locationLine(location) {
  return Number.isSafeInteger(location?.line) && location.line > 0 ? location.line : undefined;
}

function locationPaths(locations) {
  if (!Array.isArray(locations)) return [];
  const seen = new Set();
  return locations.flatMap(location => {
    // ACP locations carry a path string, not an inferred path in title/command.
    const path = text(location?.path);
    if (!path) return [];
    const line = Number.isInteger(location.line) && location.line >= 0 ? location.line : undefined;
    const identity = JSON.stringify([path, line]);
    if (seen.has(identity)) return [];
    seen.add(identity);
    const target = locationLine(location);
    return [{path, ...(target === undefined ? {} : {line: target}), pathLabel: line === undefined ? path : `${path}:${line}`}];
  });
}

/**
 * Pure compact-header presentation. `summary` is the complete visible summary;
 * `path`, when present, is the unchanged first structured location path;
 * `pathLabel` appends its supplied nonnegative integer line for display, and
 * `line` is that line when it names one a file has (locationLine), to open the file at.
 * A renderer may link summary when it equals pathLabel. Do not render path
 * again alongside summary, or link an entire multi-location summary to path.
 *
 * Optional rawInput fields must be supplied data, never parsed shell arguments.
 * Raw-input paths can describe the action but do not establish link targets.
 * Keep original titles/raw inputs in expanded details, including when a read or
 * edit header uses its structured locations instead of its custom title.
 */
// Where a tool acts, as its input names it: the first path-like field of the
// input. Shared by the tool row and an approval, so both read the same way.
export function toolInputPath(model = {}) {
  const raw = model.rawInput && typeof model.rawInput === 'object' && !Array.isArray(model.rawInput) && !model.rawInput.truncated ? model.rawInput : {};
  const input = acpMcpToolArguments(raw) || raw;
  return firstText(input.path, input.file_path, input.filePath);
}

export function toolHeaderPresentation(model = {}, {subagent = false} = {}) {
  const kind = text(model.kind).toLowerCase();
  const named = NAMED_PRESENTATIONS[canonicalName(model.toolName)];
  const namedKind = named && named.kinds.includes(kind) ? named : undefined;
  const summaryKind = namedKind ? namedKind.summaryKind : kind;
  const presentation = namedKind ? [namedKind.labelKey, namedKind.icon]
    : Object.hasOwn(KIND_PRESENTATIONS, kind) ? KIND_PRESENTATIONS[kind] : undefined;
  const paths = locationPaths(model.locations);
  const location = paths[0];
  const raw = model.rawInput && typeof model.rawInput === 'object' && !Array.isArray(model.rawInput) && !model.rawInput.truncated
    ? model.rawInput : {};
  const mcp = acpMcpToolArguments(raw) || {};
  const rawPath = toolInputPath(model);
  const pathSummary = paths.length ? paths.map(value => value.pathLabel).join(' · ') : rawPath;
  const title = firstText(model.title, model.name);
  const description = firstText(model.description, raw.description, mcp.description);
  const suppliedSummary = text(model.summary);
  const fallback = firstText(description, suppliedSummary, title);
  let summary;

  if (!presentation) {
    // A name such as Read/Bash/grep is not structured evidence of a tool kind.
    summary = firstText(pathSummary, suppliedSummary, description);
    if (summary === title) summary = '';
    return {title, icon: subagent ? 'agent' : 'tool', summary, ...(location || {})};
  }

  switch (summaryKind) {
    case 'read':
    case 'edit':
    case 'delete':
    case 'move':
      summary = pathSummary || fallback;
      break;
    case 'search': {
      const pattern = firstText(model.pattern, model.query, raw.pattern, raw.query, mcp.pattern, mcp.query);
      summary = pattern ? joinUnique([pattern, pathSummary]) : pathSummary || fallback;
      break;
    }
    case 'execute':
      // Do not turn e.g. `rg`, `cat` or `git diff` into guessed human intent.
      summary = firstText(description, title, model.command, suppliedSummary);
      break;
    case 'fetch':
      summary = firstText(model.url, raw.url, mcp.url, fallback, pathSummary);
      break;
    default:
      summary = fallback || pathSummary;
  }

  const [labelKey, icon] = presentation;
  return {labelKey, icon: subagent ? 'agent' : icon, summary, ...(location || {})};
}
