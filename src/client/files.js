import {HTTP_BASE,TRANSFER_RECEIPT_BYTES} from '../../lib/protocol.js';
import React from "react";
import {h,ui,api,useT,formatError,FileGlyph,NativeIcon} from "./shared.js";
import {transferFile} from "./api.js";
import {writeDownload} from "./file-download.js";
import {formatFileSize,fileEntryPath,fileViewState} from './files-model.js';
import {ROOT,beingRead,folderRead,folderReading,revealed,toggled,treeRows} from './files-tree-model.js';
import {filePreviewKind} from './file-type-model.js';
import {HIGHLIGHT_LIMIT,languageForFile} from './syntax-highlight.js';
import {SyntaxPreview} from './syntax-preview.js';
import { WorkspaceSearch } from './files-search.js';
import { WorkspaceGit, GitMarks } from './files-git.js';
import { gitFileChanges, withReason } from './workspace-views-model.js';
import { pathMenuTarget, publishPathMenuPage } from './workspace-path-menu.js';
import { emptyWorkspaceViews, statusRead, statusReloaded, unsavedFiles, withShown, withoutKept } from './workspace-views-store.js';
export const messages = {
  zh: { 'files.root': '工作区', 'files.location': '当前位置', 'files.empty': '空目录', 'files.failed': '无法读取远端文件',
    'files.retry': '重试读取', 'files.folderRetry': '重试', 'files.modified': '未保存', 'files.saved': '已保存', 'files.closeFile': '关闭文件',
    'files.treeTruncated': '条目太多，只显示了一部分。', 'files.imageFailed': '图片预览加载失败，可尝试刷新或下载。', 'files.edit': '编辑源码', 'files.preview': '预览', 'files.views': '工作区视图', 'files.view.files': '文件', 'files.view.search': '搜索', 'files.view.git': 'Git 改动',
    'files.splitLabel': '调整文件列表与预览区高度', 'files.splitHint': '拖动调整上下区域高度，双击恢复默认',
    'files.terminalUnavailable': '远端终端此时不可用：这个 DSH 没有提供终端面板。', 'files.terminalNotOffered': '远端终端没有打开：DSH 的终端服务没有列出远端 shell。',
    'files.terminalBackendFailed': '远端终端此时不可用：插件的后端没有给出终端的状态。', 'files.terminalNotRegistered': '远端终端此时不可用：远端 shell 还没有登记到 DSH 的终端服务里，请重新打开这个页面。',
    'files.terminalServiceFailed': '远端终端没有打开：DSH 的终端服务没有给出可用的 shell。', 'files.terminalTabFailed': '远端终端没有打开：DSH 没有能打开终端标签页的位置。',
    'files.terminalNotStarted': '远端终端没有在 10 秒内启动。可以打开右侧的终端面板，点「新建终端」旁的箭头，选择 remote-ssh。', 'files.terminalFailed': '远端终端没有打开。', 'files.noticeClose': '关闭提示',
    'files.uploading': '正在上传 {name}…', 'files.downloading': '正在下载 {name}…', 'files.transferProgress': '传输进度',
    'files.uploadStopped': '已停止上传，远端文件没有更改。', 'files.downloadStopped': '已停止下载，没有保存任何文件。',
    'files.uploadInterrupted': '上传中断，远端文件没有更改。请重试。', 'files.downloadInterrupted': '下载中断，没有保存任何文件。请重试。',
    'files.downloadUnverified': '下载的文件未通过校验，没有保存。', 'files.downloadUnavailable': '无法在此保存下载的文件。',
    'files.downloadNotWritten': '无法写入所选的文件，同名文件没有更改：{reason}', 'files.downloadFallback': '这里无法先选择保存位置：文件下载并校验完成后，才会由浏览器询问保存到哪里。',
    'pathMenu.download': '下载', 'pathMenu.copyPath': '复制路径', 'pathMenu.copyRelativePath': '复制相对路径', 'pathMenu.reference': '在输入框中引用', 'pathMenu.copied': '已复制',
    'pathMenu.copyRefused': '浏览器没有允许自动复制。请手动复制这个路径：{path}', 'pathMenu.noComposer': '这个会话现在没有显示输入框，没有写入引用。',
    'pathMenu.sending': '这个会话的消息正在发送，输入框暂时不能写入；稍后再引用。' },
  en: { 'files.root': 'Workspace', 'files.location': 'Current location', 'files.empty': 'Empty directory', 'files.failed': 'Could not read remote files',
    'files.retry': 'Retry loading', 'files.folderRetry': 'Retry', 'files.modified': 'Unsaved', 'files.saved': 'Saved', 'files.closeFile': 'Close file',
    'files.treeTruncated': 'Too many entries, showing only some of them.', 'files.imageFailed': 'Image preview could not load. Try refreshing or downloading.', 'files.edit': 'Edit source', 'files.preview': 'Preview', 'files.views': 'Workspace views', 'files.view.files': 'Files', 'files.view.search': 'Search', 'files.view.git': 'Git changes',
    'files.splitLabel': 'Resize the file list and preview', 'files.splitHint': 'Drag to resize the list and preview; double-click to reset',
    'files.terminalUnavailable': 'The remote terminal is not available here: this DSH has no terminal panel.', 'files.terminalNotOffered': 'The remote terminal did not open: the terminal service of DSH does not list the remote shell.',
    'files.terminalBackendFailed': 'The remote terminal is not available here: the plugin\'s own backend gave no terminal status.', 'files.terminalNotRegistered': 'The remote terminal is not available here: the remote shell is not registered with the terminal service of DSH; reopen this page.',
    'files.terminalServiceFailed': 'The remote terminal did not open: the terminal service of DSH gave no usable shell.', 'files.terminalTabFailed': 'The remote terminal did not open: DSH has no place to open a terminal tab.',
    'files.terminalNotStarted': 'The remote terminal did not start within 10 s. Open the terminal panel on the right, click the arrow beside “New terminal” and choose remote-ssh.', 'files.terminalFailed': 'The remote terminal did not open.', 'files.noticeClose': 'Dismiss',
    'files.uploading': 'Uploading {name}…', 'files.downloading': 'Downloading {name}…', 'files.transferProgress': 'Transfer progress',
    'files.uploadStopped': 'The upload was stopped. Nothing was written to the remote file.', 'files.downloadStopped': 'The download was stopped. Nothing was saved.',
    'files.uploadInterrupted': 'The upload was interrupted. Nothing was written to the remote file. Try again.', 'files.downloadInterrupted': 'The download was interrupted. Nothing was saved. Try again.',
    'files.downloadUnverified': 'The downloaded file could not be verified, so it was not saved.', 'files.downloadUnavailable': 'The downloaded file could not be saved here.',
    'files.downloadNotWritten': 'The chosen file could not be written, so a file of that name is as it was: {reason}',
    'files.downloadFallback': 'A place to save cannot be chosen first here: the file is downloaded and checked, and only then does the browser ask where to save it.',
    'pathMenu.download': 'Download', 'pathMenu.copyPath': 'Copy path', 'pathMenu.copyRelativePath': 'Copy relative path', 'pathMenu.reference': 'Reference in the composer', 'pathMenu.copied': 'Copied',
    'pathMenu.copyRefused': 'The browser did not allow the page to copy. Copy this path by hand: {path}', 'pathMenu.noComposer': 'This conversation is not showing its composer, so nothing was referenced.',
    'pathMenu.sending': 'A message of this conversation is being sent and its composer cannot take text now; reference it again shortly.' },
};
// What the Host wrote after a download: its verdict on what it forwarded, or nothing if the answer was cut short.
async function readReceipt(blob) {
  if (!blob || blob.size < TRANSFER_RECEIPT_BYTES) return null;
  return readJson(blob.slice(blob.size - TRANSFER_RECEIPT_BYTES));
}
async function readJson(blob) {
  try { return JSON.parse((await blob.text()).trim()); } catch { return null; }
}
// The file is handed to the browser to save, from an address that lasts only as long as that takes.
function saveBlob(blob, name) {
  if (typeof URL.createObjectURL !== 'function' || typeof URL.revokeObjectURL !== 'function') return false;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.hidden = true;
  document.body.appendChild(anchor); anchor.click(); anchor.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 0);
  return true;
}
function FileActionIcon({kind}) { return h(NativeIcon,{name:kind==='up'?'chevron-up':kind,size:15}); }
const remoteFileEditors = new Map();
export function assertFileCloseAllowed(sessionId, tab) {
  const editor = remoteFileEditors.get(`${sessionId}:${tab.id}`);
  if (editor?.blocked) { editor.notify(); throw new Error("Save or discard changes before closing this file tab"); }
}

export function remoteFileUrl(sessionId, path, inline) {
  return HTTP_BASE + "/session-download?sessionId=" + encodeURIComponent(sessionId) +
    "&path=" + encodeURIComponent(path) + (inline ? "&inline=1" : "");
}

// The file list and the open file share the body's height. Their ratio is kept for later visits, two to three until
// the person drags the bar between them. The same bounds apply to the pointer, the keyboard and a stored value.
const FILES_SPLIT_KEY = 'remote-acp.filesSplit.v1';
const FILES_SPLIT_DEFAULT = 0.4, FILES_SPLIT_MIN = 0.2, FILES_SPLIT_MAX = 0.8, FILES_SPLIT_STEP = 0.05;
function clampFilesSplit(value) {
  return Math.min(FILES_SPLIT_MAX, Math.max(FILES_SPLIT_MIN, value));
}
function readFilesSplit() {
  try {
    var raw = typeof window === 'undefined' || !window.localStorage ? null : window.localStorage.getItem(FILES_SPLIT_KEY);
    var value = raw == null ? NaN : Number(raw);
    return Number.isFinite(value) ? clampFilesSplit(value) : FILES_SPLIT_DEFAULT;
  } catch (error) { return FILES_SPLIT_DEFAULT; }
}
function writeFilesSplit(value) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) window.localStorage.setItem(FILES_SPLIT_KEY, String(value));
  } catch (error) {}
}

/*
 * What the search, the Git view and the tree keep while the person is elsewhere in the page, one level above them: the search as it
 * was left — its text and choices, the answer on hand, the result selected and where its list was scrolled — what Git reported,
 * the file selected in it and its diff, and which folders of the tree are open with what was listed in them. A view of the
 * conversation before cannot change it: each view ends with the conversation. Each view changes its own part, and only that.
 * Nothing of it outlives the conversation.
 */
export function useWorkspaceViews(sessionId) {
  const [state, setState] = React.useState({ sessionId: sessionId, views: emptyWorkspaceViews() });
  const searchScroll = React.useRef(0);
  // What is kept belongs to one conversation: from the first moment another is on the page nothing of it is shown, and it is dropped.
  const views = state.sessionId === sessionId ? state.views : emptyWorkspaceViews();
  const part = (name, update) => setState(function (current) { return { ...current, views: { ...current.views, [name]: update(current.views[name]) } }; });
  React.useEffect(function () {
    if (state.sessionId === sessionId) return;
    searchScroll.current = 0; setState({ sessionId: sessionId, views: emptyWorkspaceViews() });
  }, [sessionId, state.sessionId]);
  return { views, search: update => part('search', update), git: update => part('git', update), tree: update => part('tree', update), searchScroll };
}

/*
 * Reading the Git status of the conversation's workspace, from wherever it is asked for: by the Git view when the person first
 * comes to it, by its refresh button and by the app's own refresh, by the refresh of the tree when a report of Git's is drawn
 * beside the files, and once at the end of each turn of the conversation (useTurnEnd, below). That a read is under way is kept with the view, so that coming to the Git view while it is reads shows that
 * rather than a report that is not there. An answer that comes after the read was asked for again, or for a conversation the tab
 * has left (`shown` says which conversation is on the page now), is not kept.
 */
export function useGitStatus(sessionId, onView, shown) {
  const generation = React.useRef(0);
  React.useEffect(function () { return function () { generation.current++; }; }, []);
  return function () {
    const version = ++generation.current, forSession = sessionId;
    onView(view => ({ ...view, reading: true }));
    return api('gitStatus', { sessionId }).then(function (result) {
      if (version !== generation.current || forSession !== shown()) return;
      onView(view => statusReloaded(view, statusRead(result, Date.now())));
    });
  };
}

const NO_TURNS = () => null;

/*
 * A turn of the conversation has ended, as the plugin's own notice says it: the app hands the page a Hook over the plugin's
 * SessionStatusStore (src/client/session-status-store.js), and the entry of the conversation becomes completed with a completion it
 * did not have. What is done then is for the page to say; here only that it is known — once for each turn, and not when the
 * conversation is first seen with a completion that ended before. Without the Hook, nothing is read.
 */
export function useTurnEnd(useStatuses, sessionId, onTurnEnd) {
  const entry = (useStatuses || NO_TURNS)(snapshot => (snapshot && snapshot.byId ? snapshot.byId[sessionId] : null));
  const seen = React.useRef(null), latest = React.useRef(onTurnEnd);
  latest.current = onTurnEnd;
  React.useEffect(function () {
    if (!entry) return;
    // What is known of the conversation belongs to it: another conversation is seen for the first time.
    const known = seen.current && seen.current.sessionId === sessionId ? seen.current : (seen.current = { sessionId: sessionId, first: true, completion: null });
    const completion = entry.completionId ?? null;
    const ended = !known.first && completion !== null && known.completion !== completion;
    known.first = false;
    if (completion !== null) known.completion = completion;
    if (ended) latest.current();
  }, [sessionId, entry]);
}

export function RemoteFilesSidebar(props) {
  var t = useT();
  var sid = String(props.sessionId || "");
  var tabInfo = props.useTabInfo();
  var navigation = tabInfo && tabInfo.tab && tabInfo.tab.navigation;
  // The conversation whose files the page shows: as the page last settled on it, and as it stands at this moment.
  var shownSession = React.useRef(sid), shownNow = React.useRef(sid);
  shownNow.current = sid;
  // Where the Host said the workspace is.
  var [remotePath, setRemotePath] = React.useState("");
  var lastRequest = React.useRef({path:".",read:false});
  var [preview, setPreview] = React.useState(null);
  var [content, setContent] = React.useState("");
  var [sourceMode, setSourceMode] = React.useState(false);
  var [busy, setBusy] = React.useState(false);
  var [error, setError] = React.useState("");
  var [uploadPending, setUploadPending] = React.useState(null);
  // A file on its way: its kind, and how far it has got — an upload once the browser has counted, a download from the bytes written. The request is kept to be stopped.
  var [transfer, setTransfer] = React.useState(null);
  var transferRef = React.useRef(null);
  // A word about the page itself, such as that a transfer was stopped: its own line, not a failed directory listing.
  var [notice, setNotice] = React.useState('');
  // How the tree and the open file share the body's height; a file being open is what gives the bar a place.
  var [split, setSplit] = React.useState(readFilesSplit());
  var [dragging, setDragging] = React.useState(false);
  var dragRef = React.useRef(null), splitRef = React.useRef(FILES_SPLIT_DEFAULT);
  // The view on the page — the search, or the Git changes — is given here its way to read again, for the app's own refresh.
  var viewHandle = React.useRef(null);
  // The page has three views of one workspace: its files, a search in it, and what Git says has changed. What each keeps while the
  // person is elsewhere in the page is kept here, above them; nothing of it outlives the conversation.
  var [pane, setPane] = React.useState('files');
  var workspace = useWorkspaceViews(sid), views = workspace.views, tree = views.tree;
  // The conversation on the page now, for an answer of Git's that comes late; and the way to read the status again.
  var readGit = useGitStatus(sid, workspace.git, () => shownNow.current);
  // When a turn of the conversation has ended, Git's report is read again, since the workspace may have changed with the turn: once
  // for each turn, by the plugin's own notice of it and never by a clock, and only while a report is drawn — in the changes, or
  // beside the files in the tree. The search is not interrupted, and what has never been read is not begun.
  var paneNow = React.useRef(pane), gitNow = React.useRef(views.git);
  paneNow.current = pane; gitNow.current = views.git;
  useTurnEnd(props.useRemoteSessionStatuses, sid, function () {
    var git = gitNow.current;
    if (paneNow.current === 'search' || !git.read || git.read.status !== 'ready' || git.reading) return;
    void readGit();
  });
  // Files that left the page with unsaved edits, by path: what was read, what was typed, and the way each was shown.
  var [kept, setKept] = React.useState({});
  // A read of the workspace's root, or of a file, is one request at a time and set aside by the one after it; a folder of the tree
  // is read on its own, and is set aside only when the conversation changes or the page goes.
  var generation = React.useRef(0), folderGeneration = React.useRef(0);
  var fileRef = React.useRef(null);
  var pageRef = React.useRef(null);
  var editorRef = React.useRef(null);
  // The row of the file open in the view, in the tree.
  var currentRow = React.useRef(null), broughtIntoView = React.useRef(null);
  // A line a search result or a tool of the conversation named, to be brought into view once its file is shown.
  var wantedLine = React.useRef(null);
  var [found, setFound] = React.useState(0);
  var operationRef = React.useRef("");
  var tabId = String(tabInfo && tabInfo.tab && tabInfo.tab.id || "");
  var editorKey = sid + ":" + tabId;
  // A row of the tree, of the search results or of the changes has the app's own context menu (src/client/workspace-path-menu.js).
  // The app hands the page the bindings of its menu service, and each row says what it is when the gesture is made. What the
  // menu's items do is the page's, where the file is: the ways are given to the menu while the page is on screen, and are looked
  // up by the conversation and the tab of the row that was right-clicked.
  var getTriggerProps = props.useContextMenu().getTriggerProps;
  var menu = (path, entry, changes) => getTriggerProps(pathMenuTarget(sid, tabId, { path, entry, changes }));
  var dirty = preview && !preview.binary && content !== preview.content;
  // The file on the page as it stands, and every file that has unsaved edits: it, when it has them, and those kept aside.
  var shown = { preview: preview, content: content, sourceMode: sourceMode };
  var unsaved = unsavedFiles(kept, shown);
  var anyDirty = unsaved.length > 0;
  React.useLayoutEffect(function () {
    remoteFileEditors.set(editorKey, { blocked: !!anyDirty || !!operationRef.current,
      // Why the tab stays open is said: what is unsaved, or the save, upload or download still under way.
      notify: function () { setError(anyDirty ? t("acp.unsavedFile") : t("acp.fileSaving")); } });
    return function () { remoteFileEditors.delete(editorKey); };
  }, [editorKey, anyDirty, busy]);
  // A word about having to wait — for unsaved edits, or for a write or upload under way — is taken back once neither holds,
  // so the page never goes on saying a file is unsaved after it has been saved or its edit discarded.
  React.useEffect(function () {
    if (anyDirty || busy) return;
    setError(function (message) { return message === t("acp.unsavedFile") || message === t("acp.fileSaving") ? "" : message; });
  }, [anyDirty, busy]);
  React.useEffect(function () {
    if (!anyDirty) return;
    function preventUnload(event) { event.preventDefault(); event.returnValue = ""; }
    window.addEventListener("beforeunload", preventUnload);
    return function () { window.removeEventListener("beforeunload", preventUnload); };
  }, [anyDirty]);
  function load(path, read, moved) {
    if (!moved && operationRef.current) { setError(t("acp.fileSaving")); return; }
    // An unsaved edit belongs to its file. The file is not read again while it has one — what was typed would be replaced.
    // One kept aside is shown again as it is, with its edits, when it is opened from elsewhere; the one on the page stays, and that is said.
    if (!moved && read && unsaved.includes(path)) {
      if (preview && preview.path === path) { setError(t("acp.unsavedFile")); return; }
      var back = kept[path];
      setKept(withoutKept(kept, path)); setPreview(back.preview); setContent(back.content); setSourceMode(!!back.sourceMode); setError("");
      return;
    }
    lastRequest.current = {path:path || ".",read:!!read};
    var version = ++generation.current;
    setBusy(true); setError("");
    // A file that leaves the page with unsaved edits is kept aside under its path, to be shown again with them. It is the file that
    // was on the page when this was asked for: it cannot have changed meanwhile. One of the conversation before is not kept.
    var leaving = shown;
    var keep = function () { if (!moved) setKept(function (current) { return withShown(current, leaving); }); };
    api("sessionFiles", { sessionId: sid, action: read ? "read" : "list", path: path || "." }).then(function (r) {
      if (version !== generation.current) return;
      setBusy(false);
      // A listing of the root is kept for the tree — what it holds, or why it could not be read.
      if (!read) { keepListing(ROOT, r); return; }
      if (!r || !r.ok) {
        // The limit is on text a page can hold and edit. An image is not read into the page at all: it is shown from the download
        // stream (remoteFileUrl), which carries a file of any size, so an image past the text limit is previewed as any other.
        if (read && r?.code === 'file_too_large') { keep(); setPreview({ path, binary: true, tooLarge: filePreviewKind(path) !== 'image', viewRevision: version }); setContent(''); return; }
        setError(formatError(r, t("files.failed"))); return;
      }
      keep();
      var file = Object.assign({}, r, { path: path, content: String(r.content || ""), viewRevision:version });
      setPreview(file); setContent(file.content); setSourceMode(false);
    });
  }
  // What is kept of the Host's answer to a listing — of the root or of a folder of the tree — under the folder's path. Where the Host
  // said the root is heads the page; the rows are drawn from it in natural order, as the app's own tree draws them.
  function keepListing(path, r) {
    if (path === ROOT && r?.ok) setRemotePath(r.remotePath || "");
    // Why it could not be read, as the search and the Git views say a failure: the plugin's words, and the Host's reason after them when it gave one.
    workspace.tree(function (tree) { return { ...tree, folders: { ...tree.folders, [path]: folderRead(tree.folders[path], r, formatError(r, '')) } }; });
  }
  // The folders on the way to a file are opened for it, so that the tree shows it where it is. A path may come from outside as a
  // tool named it, absolute: it lies in the workspace only under where the Host said the workspace is; elsewhere nothing can show it.
  function openWay(path) {
    workspace.tree(function (tree) { return revealed(tree, path, remotePath); });
  }
  // The entries of a folder are read when it is first opened, and kept: opening and closing it again lists nothing anew. They are read
  // again when the person asks for what the page shows to be read again. While they are being read the rows already drawn stay.
  // An answer that comes for a conversation the tab has left, or after the page has gone, is not kept.
  function readFolder(path) {
    if (beingRead(tree.folders[path])) return;
    const version = folderGeneration.current, forSession = sid;
    workspace.tree(function (tree) { return { ...tree, folders: { ...tree.folders, [path]: folderReading(tree.folders[path]) } }; });
    api("sessionFiles", { sessionId: sid, action: "list", path: path }).then(function (r) {
      if (version !== folderGeneration.current || forSession !== shownNow.current) return;
      keepListing(path, r);
    });
  }
  React.useEffect(function () {
    for (const path of tree.open) if (!tree.folders[path]) readFolder(path);
  }, [tree.open, tree.folders]);
  React.useEffect(function () {
    // The tab has been moved to another conversation: nothing of the files of the one before stays on the page — not the file that was
    // open nor an edit of it, kept aside or on the page (which could then be saved into the other conversation's workspace), nor a write
    // or an upload still under way for it, whose answer will not be shown here. The tree of the one before is dropped with the rest
    // that was kept for it.
    const moved = shownSession.current !== sid;
    if (moved) {
      shownSession.current = sid;
      generation.current++; folderGeneration.current++; operationRef.current = ""; setBusy(false);
      setPreview(null); setContent(""); setSourceMode(false); setRemotePath(""); setUploadPending(null); setError(""); setTransfer(null); transferRef.current = null;
      setKept({});
    }
    var path = navigation && navigation.params && navigation.params.path;
    // A file the app asks the tab to show is shown with the folders on its way open, and with the root of the workspace listed for
    // the tree when it is not yet.
    if (path && !tree.folders[ROOT]) readFolder(ROOT);
    load(path || ROOT, !!path, moved);
    // A file the app asks the tab to show — as a tool of the conversation does, naming a line with it — is brought to that line
    // once it is shown, as a search result is. A line that is no line of a file is not looked for.
    const named = navigation && navigation.params && navigation.params.line;
    if (path) { openWay(path); wantedLine.current = { path: path, line: Number.isSafeInteger(named) && named > 0 ? named : null }; setFound(found + 1); }
  }, [sid, navigation && navigation.revision]);
  // A page that is closed while a file is on its way stops the transfer; the Host then stops ssh, and nothing half done is kept.
  React.useEffect(function () { return function () { transferRef.current?.abort(); folderGeneration.current++; }; }, []);
  // The app's refresh — its command, from its menu or its shortcut — asks for what the page shows to be read again: the open file, or
  // the root of the workspace; every folder of the tree that is open, its rows staying meanwhile; and, when a report of Git's is on
  // hand and so is drawn beside the files, that too. It does here what the page's own refresh button does. The page is asked afresh
  // each time, so it is as it is then, not as it was when the command was registered.
  var refreshNow = React.useRef(null);
  refreshNow.current = function () {
    if (pane !== 'files') { if (viewHandle.current) viewHandle.current(); return; }
    if (busy) return;
    // With a file open the root is listed again beside it, its rows staying as those of any folder do.
    if (preview) { load(preview.path, true); readFolder(ROOT); } else load(ROOT, false);
    for (const path of tree.open) readFolder(path);
    if (views.git.read !== null) readGit();
  };
  var actions = tabInfo && tabInfo.tab && tabInfo.tab.actions;
  React.useEffect(function () {
    if (!actions) return;
    return actions.bindCommands({ refresh: function () { refreshNow.current(); } });
  }, [actions]);
  // The file open in the view is marked in the tree, and is brought into view when it changes or when its row comes to be drawn.
  const currentPath = preview ? preview.path : null;
  React.useEffect(function () {
    const row = currentRow.current;
    // A row that is not drawn — its folder is closed, or not listed yet — is waited for: the tree is looked at again when it is.
    if (!row || broughtIntoView.current === currentPath) return;
    broughtIntoView.current = currentPath;
    row.scrollIntoView({ block: 'nearest' });
  }, [currentPath, tree]);
  function save() {
    if (!preview || !dirty || operationRef.current) return;
    operationRef.current = "write";
    var version = ++generation.current;
    setBusy(true); setError("");
    api("sessionFiles", { sessionId: sid, action: "write", path: preview.path,
      content: content, expectedVersion: preview.version }).then(function (r) {
      if (version !== generation.current) return;
      operationRef.current = ""; setBusy(false);
      if (!r || !r.ok) { setError(formatError(r, t("acp.fileConflict"))); return; }
      setPreview(Object.assign({}, preview, r, { path: preview.path, content: content }));
    });
  }
  function transferEnded() { operationRef.current = ""; setBusy(false); setTransfer(null); transferRef.current = null; }
  function upload(file, overwrite) {
    if (!file || busy || anyDirty) return;
    const listed = tree.folders[ROOT]?.entries || [];
    if (!overwrite && listed.some(function (entry) { return entry.name === file.name; })) {
      setUploadPending(file); return;
    }
    if (operationRef.current) return;
    operationRef.current = "upload";
    setUploadPending(null);
    // A file is uploaded to the root of the workspace, the place the page heads with.
    var path = fileEntryPath(ROOT, file.name);
    var version = ++generation.current;
    var controller = new AbortController(); transferRef.current = controller;
    setBusy(true); setError(""); setNotice(""); setTransfer({ kind: "upload", name: file.name, loaded: null, total: null });
    // The size is the file's own, as the browser knows it: the remote program waits for exactly that many bytes.
    transferFile(HTTP_BASE + "/session-upload?sessionId=" + encodeURIComponent(sid) + "&path=" + encodeURIComponent(path) +
      (overwrite ? "&overwrite=true" : "") + "&size=" + file.size, {
      method: "POST", body: file, headers: { "x-requested-with": "XMLHttpRequest" }, signal: controller.signal,
      onProgress: function (progress) { if (transferRef.current === controller) setTransfer({ kind: "upload", name: file.name, loaded: progress.loaded, total: progress.total }); }
    }).then(function (result) {
      if (version !== generation.current) return;
      transferEnded();
      var value = result.response;
      if (!result.ok || !value || !value.ok) { setError(formatError(value, t("agents.upload"))); return; }
      load(ROOT, false);
    }).catch(function (err) {
      if (version !== generation.current) return;
      transferEnded();
      // A transfer that was stopped is said as that; one that broke is a failure, said where a refusal is.
      if (err.code === 'cancelled') setNotice(t("files.uploadStopped")); else setError(err.code === 'network_error' ? t("files.uploadInterrupted") : String(err.message || err));
    });
  }
  // How a download that saved nothing is said: one that was stopped on its own line, the others as failures — in the words of the
  // Host or of its receipt, of the browser on the file it could not write, or else of the page.
  function downloadFailed(failure) {
    if (failure.code === 'cancelled') setNotice(t("files.downloadStopped"));
    else if (failure.code === 'interrupted') setError(t("files.downloadInterrupted"));
    else if (failure.code === 'unavailable') setError(t("files.downloadNotWritten", { reason: failure.error }));
    else setError(formatError(failure, t("files.downloadUnverified")));
  }
  // A file is downloaded as it was from the document's bar — also from its row in the tree, without being opened first.
  function download(path) {
    if (operationRef.current) return;
    operationRef.current = "download";
    var version = ++generation.current;
    var controller = new AbortController(); transferRef.current = controller;
    var name = path.slice(path.lastIndexOf('/') + 1);
    var url = remoteFileUrl(sid, path, false) + "&receipt=1";
    // The size of the file is the length of the answer without the receipt that follows it; both are the browser's own count.
    var size = function (total) { return Math.max(total - TRANSFER_RECEIPT_BYTES, 0); };
    setBusy(true); setError(""); setNotice("");
    // Where the browser cannot ask where to save first, the file is fetched by the page, checked against what the Host read, and
    // only then handed to the browser to save — a download that still works and is still checked. That no place is chosen first
    // is said, as it is not what was asked for.
    function takeWhole() {
      setNotice(t("files.downloadFallback"));
      setTransfer({ kind: "download", name: name, loaded: null, total: null });
      transferFile(url, {
        responseType: "blob", signal: controller.signal,
        onProgress: function (progress) {
          if (transferRef.current === controller) setTransfer({ kind: "download", name: name, loaded: Math.min(progress.loaded, size(progress.total)), total: size(progress.total) });
        }
      }).then(async function (result) {
        // The conversation shown may have changed while the file was on its way; a download that was asked for is still saved.
        // A refusal is the Host's own words, small; a file is answered with the receipt after it.
        const refused = result.ok ? null : await readJson(result.response);
        const receipt = result.ok ? await readReceipt(result.response) : null;
        if (version === generation.current) transferEnded();
        if (refused || !receipt || receipt.ok !== true) {
          if (version === generation.current) setError(formatError(refused || receipt, t("files.downloadUnverified")));
          return;
        }
        if (!saveBlob(result.response.slice(0, result.response.size - TRANSFER_RECEIPT_BYTES), name) && version === generation.current) setError(t("files.downloadUnavailable"));
      }).catch(function (err) {
        if (version !== generation.current) return;
        transferEnded();
        // A transfer that was stopped is said as that; one that broke is a failure.
        if (err.code === 'cancelled') setNotice(t("files.downloadStopped")); else setError(t("files.downloadInterrupted"));
      });
    }
    // Where to save is asked for first, in the click's own call stack — a browser shows its dialog only to a person's click —
    // and no byte of the file is asked for until a place is chosen.
    if (typeof window.showSaveFilePicker !== "function") return takeWhole();
    window.showSaveFilePicker({ suggestedName: name }).then(function (handle) {
      if (version === generation.current) setTransfer({ kind: "download", name: name, loaded: null, total: null });
      return writeDownload(url, handle, {
        signal: controller.signal,
        // How far the file has got is counted from the bytes written to it, never from the bytes that have merely arrived.
        onProgress: function (progress) {
          if (transferRef.current === controller) setTransfer({ kind: "download", name: name, loaded: progress.loaded, total: progress.total });
        }
      }).then(function (result) {
        if (version === generation.current) transferEnded();
        // A download that was asked for is still written when the conversation shown changes meanwhile; what came of it is said
        // where it was asked for.
        if (!result.ok && version === generation.current) downloadFailed(result);
      });
    }, function (refusal) {
      if (version !== generation.current) return;
      // The dialog was closed without choosing a place: nothing is downloaded, which is said as a download that was stopped is.
      if (refusal?.name === 'AbortError') { transferEnded(); setNotice(t("files.downloadStopped")); return; }
      // The browser would not ask where to save (by its own policy, for instance): the file is taken whole and saved by the browser as before.
      takeWhole();
    });
  }
  function stopTransfer() { transferRef.current?.abort(); }
  // What the menu of a path does is the page's, where the file is downloaded, opened and named (src/client/workspace-path-menu.js).
  // The menu is given the ways as the page stands when it opens, not as it stood when the row was drawn.
  var menuWays = React.useRef(null);
  menuWays.current = { root: remotePath, busy: busy, download: download, open: path => openFound({ path: path }), say: setNotice };
  React.useEffect(function () { return publishPathMenuPage(sid, tabId, menuWays); }, [sid, tabId]);
  // The file open in the view leaves it: the tree has the page to itself again. Its unsaved edits, if it has them, wait with it.
  function closeFile() {
    if (busy || operationRef.current) return;
    setKept(function (current) { return withShown(current, shown); });
    setPreview(null); setContent(""); setSourceMode(false); setError("");
    lastRequest.current = { path: ROOT, read: false };
  }
  // Why the Host could not list a folder: said as a failure of the page is — the plugin's words, and the Host's reason after them when it gave one.
  const unreadable = reason => reason ? withReason(t('files.failed'), reason) : t('files.failed');
  const root = tree.folders[ROOT];
  // Why the root of the workspace could not be listed, when nothing of it is on hand: said on the page as a failure is, with the way to try again.
  const rootFailed = root?.entries === undefined && root?.error !== undefined;
  const failure = error || (rootFailed ? unreadable(root.error) : '');
  // How the root of the workspace stands: being read, not read, read and empty, or holding entries.
  const view = fileViewState({busy,loaded:root?.entries !== undefined || rootFailed,preview:null,entries:root?.entries || [],error:failure});
  const fileKind = preview ? filePreviewKind(preview.path) : 'text';
  const language = preview ? languageForFile(preview.path) : 'plain';
  let jsonText = null;
  if (fileKind === 'json' && content.length <= HIGHLIGHT_LIMIT) {
    try { jsonText = JSON.stringify(JSON.parse(content), null, 2); } catch { jsonText = null; }
  }
  const jsonView = !sourceMode && !dirty ? jsonText : null;
  const markdownView = fileKind === 'markdown' && !sourceMode && !dirty;
  const svgView = fileKind === 'svg' && !preview?.binary && !sourceMode && !dirty;
  const codeView = !preview?.binary && !markdownView && !jsonView && !svgView && language !== 'plain' && !sourceMode && !dirty && content.length <= HIGHLIGHT_LIMIT;
  const canTogglePreview = !preview?.binary && (fileKind === 'markdown' || fileKind === 'svg' || !!jsonText || (language !== 'plain' && content.length <= HIGHLIGHT_LIMIT));
  // Where the Host said the workspace is: its path, the last part set apart — shown only once the Host has said.
  const displayPath = remotePath, leafStart = displayPath.lastIndexOf('/') + 1;
  const action = (kind, label, onClick, disabled = busy || dirty) => h(ui.Button, {
    variant:'ghost', size:'sm', className:'rssh-files-tool', title:label, 'aria-label':label, disabled, onClick,
  }, h(FileActionIcon,{kind}));
  const empty = label => h('div',{className:'rssh-files-empty'},
    busy ? h(ui.StateDot,{state:'ongoing'}) : h(FileGlyph,{directory:!preview,name:preview?.path||'.'}), h('p',null,label));
  const atDepth = depth => ({ '--rssh-files-depth': depth });
  // A result of the search or a changed file — from its row, or from the menu of its row — opens here, in the file view, as if it
  // had been opened from the tree — at its line when one is named, and with the folders on its way open. The line is remembered with the file it belongs to, so it is waited for while
  // that file is read, whatever else is on screen meanwhile. A file whose unsaved edits are on the page is that file already: it is
  // brought to the line as it is, with them.
  const openFound = result => { setPane('files'); wantedLine.current = { path: result.path, line: result.line ?? null }; setFound(found + 1); if (!(dirty && preview?.path === result.path)) void load(result.path, true); openWay(result.path); };
  React.useEffect(function () {
    const wanted = wantedLine.current;
    if (!wanted) return;
    // A line is looked for only in the file that was asked for. A file that failed to open, or was not asked for after all, leaves none to look for later.
    const shown = !!preview && preview.path === wanted.path;
    if (!shown && (!busy || lastRequest.current.path !== wanted.path)) { wantedLine.current = null; return; }
    if (!shown || busy) return;
    wantedLine.current = null;
    const number = wanted.line;
    if (number === null) return;
    // The code preview has one element a line; the plain editor is one text area, where the line is selected to bring it into view.
    const line = pageRef.current && pageRef.current.querySelector('[data-line="' + number + '"]');
    if (line) {
      line.scrollIntoView({ block: 'center' }); line.classList.add('rssh-files-line-target');
      setTimeout(function () { line.classList.remove('rssh-files-line-target'); }, 1800);
    } else if (editorRef.current) {
      const rows = content.split('\n'), start = rows.slice(0, number - 1).reduce(function (sum, row) { return sum + row.length + 1; }, 0);
      editorRef.current.focus(); editorRef.current.setSelectionRange(start, start + (rows[number - 1] || '').length);
    }
  }, [preview, busy, content, found]);
  // The views can be changed while a file has unsaved edits — the edits stay with their file — but not while a read, a write or a transfer is under way.
  const viewButton = (value, label) => h(ui.Button, { size:'sm', variant:'ghost', className:'rssh-ws-toggle', role:'tab', 'aria-selected': pane===value,
    disabled: busy, onClick: () => setPane(value) }, label);
  // A line under an open folder saying how it stands. What could not be read offers the way to try again, drawn as the search and the
  // Git view draw their own.
  const note = item => h('li', { key: item.path + ':' + item.note, className: 'rssh-files-note', 'data-note': item.note, style: atDepth(item.depth),
      role: item.note === 'failed' ? 'alert' : 'status' },
    item.note === 'loading' ? h(ui.StateDot, { state: 'ongoing' }) : null,
    // The text takes the row's width; the state dot before it keeps its own size (its class is named so that the rule for the text does not reach it).
    h('span', { className: 'rssh-files-note-text' }, item.note === 'failed' ? unreadable(item.error) : t(item.note === 'empty' ? 'files.empty' : item.note === 'truncated' ? 'files.treeTruncated' : 'agents.loading')),
    item.note === 'failed' ? h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-files-retry', onClick: () => readFolder(item.path) }, t('files.folderRetry')) : null);
  // A row of the tree: a folder opens and closes in place, a file opens in the view below. The file open in the view is the current one,
  // a file with unsaved edits says so, and what Git reported of a file is said beside its name when a report is on hand.
  const row = item => item.kind === 'note' ? note(item) : h('li', { key: item.path, className: 'rssh-files-item' },
    h(ui.Button, { ref: item.path === currentPath ? currentRow : undefined, variant: 'ghost', className: 'rssh-files-row', title: item.path, disabled: busy, style: atDepth(item.depth),
      ...(item.entry === 'directory' ? { 'aria-expanded': item.expanded } : {}),
      ...(item.path === currentPath ? { 'aria-current': 'page' } : {}),
      ...menu(item.path, item.entry === 'directory' ? 'directory' : 'file'),
      onClick: () => item.entry === 'directory' ? workspace.tree(tree => toggled(tree, item.path)) : load(item.path, true) },
      h('span', { className: 'rssh-files-glyph' }, h(FileGlyph, { directory: item.entry === 'directory', name: item.name, open: item.expanded })),
      h('span', { className: 'rssh-files-name' }, item.name),
      unsaved.includes(item.path) ? h('span', { className: 'rssh-files-dirty' }, t('files.modified')) : null,
      h(GitMarks, { changes: gitFileChanges(views.git.read?.report, item.path, t) })));
  var splitNow = split == null ? FILES_SPLIT_DEFAULT : split;
  var splitOther = Math.round((1 - splitNow) * 1000) / 1000;
  splitRef.current = splitNow;
  function updateSplit(value, persist) {
    var next = clampFilesSplit(Math.round(value * 1000) / 1000);
    splitRef.current = next;
    setSplit(next);
    if (persist) writeFilesSplit(next);
  }
  function splitPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.preventDefault) event.preventDefault();
    dragRef.current = { pointerId: event.pointerId };
    setDragging(true);
    var target = event.currentTarget;
    if (target && event.pointerId !== undefined && typeof target.setPointerCapture === 'function') target.setPointerCapture(event.pointerId);
  }
  function splitPointerMove(event) {
    if (!dragRef.current) return;
    if (event.pointerId !== undefined && dragRef.current.pointerId !== undefined && event.pointerId !== dragRef.current.pointerId) return;
    var body = event.currentTarget && event.currentTarget.parentElement;
    var rect = body && body.getBoundingClientRect ? body.getBoundingClientRect() : null;
    if (!rect || !(rect.height > 0)) return;
    var next = Math.round((event.clientY - rect.top) / rect.height * 1000) / 1000;
    if (next !== splitNow) updateSplit(next, false);
  }
  function splitPointerEnd(event) {
    if (!dragRef.current) return;
    if (event && event.pointerId !== undefined && dragRef.current.pointerId !== undefined && event.pointerId !== dragRef.current.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    writeFilesSplit(splitRef.current);
    var target = event && event.currentTarget;
    if (target && event.pointerId !== undefined && typeof target.releasePointerCapture === 'function') target.releasePointerCapture(event.pointerId);
  }
  function splitKeyDown(event) {
    var next = event.key === 'ArrowUp' ? splitNow - FILES_SPLIT_STEP
      : event.key === 'ArrowDown' ? splitNow + FILES_SPLIT_STEP
      : event.key === 'Home' ? FILES_SPLIT_MIN
      : event.key === 'End' ? FILES_SPLIT_MAX : null;
    if (next === null) return;
    event.preventDefault();
    updateSplit(next, true);
  }
  function splitReset() { updateSplit(FILES_SPLIT_DEFAULT, true); }
  return h("section", { ref: pageRef, className: "rssh-session-files", "aria-label": t("agents.filesTitle"), 'aria-busy':busy },
    h('div',{className:'rssh-ws-bar rssh-ws-switch', role:'tablist', 'aria-label':t('files.views')},
      viewButton('files', t('files.view.files')), viewButton('search', t('files.view.search')), viewButton('git', t('files.view.git'))),
    notice ? h('div',{role:'status',className:'rssh-files-notice'},h('span',null,notice),
      h(ui.Button,{size:'sm',variant:'ghost',className:'rssh-files-notice-close','aria-label':t('files.noticeClose'),title:t('files.noticeClose'),onClick:()=>setNotice('')},h(NativeIcon,{name:'close',size:14}))) : null,
    pane==='search' ? h(WorkspaceSearch, { key: 'search:'+sid, sessionId: sid, onOpen: openFound, view: views.search, onView: workspace.search, scroll: workspace.searchScroll, handle: viewHandle, contextMenu: menu }) :
    pane==='git' ? h(WorkspaceGit, { key: 'git:'+sid, sessionId: sid, onOpen: openFound, onRead: readGit, view: views.git, onView: workspace.git, handle: viewHandle, contextMenu: menu }) :
    h(React.Fragment, null,
    h('div',{className:'rssh-files-toolbar'},
      // The workspace heads the page: where the Host said it is, with the whole path for whoever rests on it. With a tree there is
      // nowhere to navigate back from, so the ways up that the page had are gone.
      h('nav',{className:'rssh-files-location','aria-label':t('files.location')},
        h('span',{className:'rssh-files-root',title:t('files.root')},
          h(FileGlyph,{directory:true,name:''}),h('span',{className:'rssh-files-root-label'},t('files.root'))),
        remotePath ? h('span',{className:'rssh-files-path',title:remotePath,'aria-current':'page'},
          h('span',{className:'rssh-files-path-parent'},displayPath.slice(0,leafStart)),h('span',{className:'rssh-files-path-leaf'},displayPath.slice(leafStart))) : null),
      h('div',{className:'rssh-files-tools'},
        action('refresh',t('agents.refresh'),()=>refreshNow.current()),
        action('upload',t('agents.upload'),()=>fileRef.current.click(),busy||anyDirty))),
    h("input", { ref: fileRef, type: "file", hidden: true, onChange: function (e) {
      var file = e.target.files && e.target.files[0]; e.target.value = ""; upload(file, false);
    } }),
    failure ? h('div',{role:'alert',className:'rssh-files-feedback'},h('span',null,failure),
      !dirty ? h(ui.Button,{size:'sm',variant:'ghost',disabled:busy,onClick:()=>error?load(lastRequest.current.path,lastRequest.current.read):readFolder(ROOT)},t('files.retry')) : null) : null,
    // The tree of the workspace, and below it the file open in the view; each has its own share of the height and scrolls by itself.
    h('div',{className:'rssh-files-body',...(preview?{'data-document':'', style:{'--rssh-files-list-grow':String(splitNow),'--rssh-files-document-grow':String(splitOther)}}:{})},
      view==='loading' ? empty(t('agents.loading'))
      : view==='error' ? empty(t('files.failed'))
      : view==='empty' ? empty(t('files.empty'))
      : h('ul',{className:'rssh-files-list rssh-files-tree','aria-label':t('agents.filesTitle')},treeRows(tree).map(row)),
      preview ? h('div',{className:'rssh-files-splitter', role:'separator', tabIndex:0,
        'aria-orientation':'horizontal', 'aria-label':t('files.splitLabel'), 'aria-valuemin':Math.round(FILES_SPLIT_MIN*100),
        'aria-valuemax':Math.round(FILES_SPLIT_MAX*100), 'aria-valuenow':Math.round(splitNow*100), title:t('files.splitHint'),
        'data-dragging':dragging?'true':undefined, onPointerDown:splitPointerDown, onPointerMove:splitPointerMove,
        onPointerUp:splitPointerEnd, onPointerCancel:splitPointerEnd, onLostPointerCapture:splitPointerEnd,
        onKeyDown:splitKeyDown, onDoubleClick:splitReset}) : null,
      preview ? h('div',{className:'rssh-file-document'},
        h('div',{className:'rssh-files-document-bar'},
          // Which file this is, by its path in the workspace, with where the Host said it is.
          h('span',{className:'rssh-files-document-path',title:preview.remotePath||preview.path},preview.path),
          h('span',{className:'rssh-files-document-meta'},
            dirty ? h('span',{className:'rssh-files-dirty'},t('files.modified')) : formatFileSize(preview.size)),
          h('div',{className:'rssh-files-document-actions'},
            canTogglePreview ? h(ui.Button,{variant:'ghost',size:'sm',disabled:busy||dirty,onClick:()=>setSourceMode(value=>!value)},
              t(sourceMode?'files.preview':'files.edit')) : null,
            !preview.binary ? h(ui.Button,{variant:dirty?'primary':'ghost',size:'sm',disabled:busy||!dirty,onClick:save},t('acp.saveFile')) : null,
            dirty ? h(ui.Button,{variant:'ghost',size:'sm',disabled:busy,onClick:()=>setContent(preview.content)},t('acp.discardFile')) : null,
            // Where to save is asked for first; the file is then written there as it arrives and kept only if what the Host read says it arrived intact.
            h(ui.Button,{variant:'ghost',size:'sm',className:'rssh-files-tool',disabled:busy,onClick:()=>download(preview.path),title:t('agents.download'),'aria-label':t('agents.download')},h(FileActionIcon,{kind:'download'})),
            h(ui.Button,{variant:'ghost',size:'sm',className:'rssh-files-tool',disabled:busy,title:t('files.closeFile'),'aria-label':t('files.closeFile'),onClick:closeFile},h(FileActionIcon,{kind:'close'})))),
        preview.binary
          ? (!preview.tooLarge && fileKind === 'image'
            ? h('div',{className:'rssh-files-image-view'},h('img',{key:preview.viewRevision,className:'rssh-files-image',src:remoteFileUrl(sid,preview.path,true),alt:preview.path,onError:()=>setError(t('files.imageFailed'))}))
            : empty(t(preview.tooLarge?'acp.previewTooLarge':'agents.binary')))
          : svgView
            ? h('div',{className:'rssh-files-image-view'},h('img',{key:preview.viewRevision + ':' + content.length,className:'rssh-files-image',src:'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(content),alt:preview.path,onError:()=>setError(t('files.imageFailed'))}))
            : markdownView
              ? h('div',{className:'rssh-files-markdown'},h(ui.MarkdownText,{text:content,labels:{}}))
              : jsonView !== null
              ? h(SyntaxPreview,{text:jsonView,language:'json',label:preview.path})
              : codeView
                ? h(SyntaxPreview,{text:content,language,label:preview.path})
                : h('textarea',{ref:editorRef,className:'rssh-file-editor',value:content,readOnly:busy,'aria-label':preview.path,spellCheck:false,wrap:'off',onChange:event=>setContent(event.target.value)})) : null),
    h('div',{className:'rssh-files-footer',role:'status'},
      // While a file moves, how far it has got is shown only once the browser has counted both numbers; never an estimate.
      transfer ? h(React.Fragment,null,h(ui.StateDot,{state:'ongoing'}),
          t(transfer.kind==='upload'?'files.uploading':'files.downloading',{name:transfer.name}),
          Number.isSafeInteger(transfer.loaded) && Number.isSafeInteger(transfer.total) && transfer.total>0 && transfer.loaded<=transfer.total
            ? h(React.Fragment,null,h('progress',{className:'rssh-files-transfer-progress',max:transfer.total,value:transfer.loaded,'aria-label':t('files.transferProgress')}),
              h('span',{className:'rssh-files-transfer-counts'},formatFileSize(transfer.loaded),' / ',formatFileSize(transfer.total))) : null,
          h(ui.Button,{variant:'ghost',size:'sm',className:'rssh-files-transfer-stop',onClick:stopTransfer},t('acp.stop')))
        : busy ? h(React.Fragment,null,h(ui.StateDot,{state:'ongoing'}),t(operationRef.current?'acp.fileSaving':'agents.loading'))
        : preview ? (dirty?t('files.modified'):preview.binary?'':t('files.saved')) : ''),
    uploadPending ? h(ui.Modal, { open: true, title: t("acp.overwriteFile"), closeLabel: t("acp.close"),
      onClose: function () { setUploadPending(null); }, footer: h(React.Fragment, null,
        h(ui.Button, { variant: "outline", onClick: function () { setUploadPending(null); } }, t("acp.close")),
        h(ui.Button, { variant: "primary", onClick: function () { upload(uploadPending, true); } }, t("acp.overwriteFile")))
    }, uploadPending.name) : null
    ));
}
