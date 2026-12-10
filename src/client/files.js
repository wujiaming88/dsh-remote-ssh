import {HTTP_BASE,TRANSFER_RECEIPT_BYTES} from '../../lib/protocol.js';
import React from "react";
import {h,ui,api,useT,formatError,FileGlyph,NativeIcon} from "./shared.js";
import {transferFile} from "./api.js";
import {writeDownload} from "./file-download.js";
import {fileParentTarget} from './ui-pure.js';
import {formatFileSize,fileEntryPath,fileDirectory,fileViewState} from './files-model.js';
import {filePreviewKind} from './file-type-model.js';
import {HIGHLIGHT_LIMIT,languageForFile} from './syntax-highlight.js';
import {SyntaxPreview} from './syntax-preview.js';
import { WorkspaceSearch } from './files-search.js';
import { WorkspaceGit } from './files-git.js';
import { emptyWorkspaceViews, unsavedFiles, withShown, withoutKept } from './workspace-views-store.js';
export const messages = {
  zh: { 'files.root': '工作区', 'files.location': '当前位置', 'files.empty': '此目录为空', 'files.failed': '无法读取远端文件',
    'files.retry': '重试读取', 'files.modified': '未保存', 'files.saved': '已保存', 'files.items': '{count} 项',
    'files.truncated': '仅显示前 2000 项，请进入子目录继续浏览。', 'files.imageFailed': '图片预览加载失败，可尝试刷新或下载。', 'files.edit': '编辑源码', 'files.preview': '预览', 'files.views': '工作区视图', 'files.view.files': '文件', 'files.view.search': '搜索', 'files.view.git': 'Git 改动',
    'files.terminalUnavailable': '远端终端此时不可用：这个 DSH 没有提供终端面板。', 'files.terminalNotOffered': '远端终端没有打开：DSH 的终端服务没有列出远端 shell。',
    'files.terminalBackendFailed': '远端终端此时不可用：插件的后端没有给出终端的状态。', 'files.terminalNotRegistered': '远端终端此时不可用：远端 shell 还没有登记到 DSH 的终端服务里，请重新打开这个页面。',
    'files.terminalServiceFailed': '远端终端没有打开：DSH 的终端服务没有给出可用的 shell。', 'files.terminalTabFailed': '远端终端没有打开：DSH 没有能打开终端标签页的位置。',
    'files.terminalNotStarted': '远端终端没有在 10 秒内启动。可以打开右侧的终端面板，点「新建终端」旁的箭头，选择 remote-ssh。', 'files.terminalFailed': '远端终端没有打开。', 'files.noticeClose': '关闭提示',
    'files.uploading': '正在上传 {name}…', 'files.downloading': '正在下载 {name}…', 'files.transferProgress': '传输进度',
    'files.uploadStopped': '已停止上传，远端文件没有更改。', 'files.downloadStopped': '已停止下载，没有保存任何文件。',
    'files.uploadInterrupted': '上传中断，远端文件没有更改。请重试。', 'files.downloadInterrupted': '下载中断，没有保存任何文件。请重试。',
    'files.downloadUnverified': '下载的文件未通过校验，没有保存。', 'files.downloadUnavailable': '无法在此保存下载的文件。',
    'files.downloadNotWritten': '无法写入所选的文件，同名文件没有更改：{reason}', 'files.downloadFallback': '这里无法先选择保存位置：文件下载并校验完成后，才会由浏览器询问保存到哪里。' },
  en: { 'files.root': 'Workspace', 'files.location': 'Current location', 'files.empty': 'This directory is empty', 'files.failed': 'Could not read remote files',
    'files.retry': 'Retry loading', 'files.modified': 'Unsaved', 'files.saved': 'Saved', 'files.items': '{count} items',
    'files.truncated': 'Showing the first 2,000 entries. Open a subdirectory to browse further.', 'files.imageFailed': 'Image preview could not load. Try refreshing or downloading.', 'files.edit': 'Edit source', 'files.preview': 'Preview', 'files.views': 'Workspace views', 'files.view.files': 'Files', 'files.view.search': 'Search', 'files.view.git': 'Git changes',
    'files.terminalUnavailable': 'The remote terminal is not available here: this DSH has no terminal panel.', 'files.terminalNotOffered': 'The remote terminal did not open: the terminal service of DSH does not list the remote shell.',
    'files.terminalBackendFailed': 'The remote terminal is not available here: the plugin\'s own backend gave no terminal status.', 'files.terminalNotRegistered': 'The remote terminal is not available here: the remote shell is not registered with the terminal service of DSH; reopen this page.',
    'files.terminalServiceFailed': 'The remote terminal did not open: the terminal service of DSH gave no usable shell.', 'files.terminalTabFailed': 'The remote terminal did not open: DSH has no place to open a terminal tab.',
    'files.terminalNotStarted': 'The remote terminal did not start within 10 s. Open the terminal panel on the right, click the arrow beside “New terminal” and choose remote-ssh.', 'files.terminalFailed': 'The remote terminal did not open.', 'files.noticeClose': 'Dismiss',
    'files.uploading': 'Uploading {name}…', 'files.downloading': 'Downloading {name}…', 'files.transferProgress': 'Transfer progress',
    'files.uploadStopped': 'The upload was stopped. Nothing was written to the remote file.', 'files.downloadStopped': 'The download was stopped. Nothing was saved.',
    'files.uploadInterrupted': 'The upload was interrupted. Nothing was written to the remote file. Try again.', 'files.downloadInterrupted': 'The download was interrupted. Nothing was saved. Try again.',
    'files.downloadUnverified': 'The downloaded file could not be verified, so it was not saved.', 'files.downloadUnavailable': 'The downloaded file could not be saved here.',
    'files.downloadNotWritten': 'The chosen file could not be written, so a file of that name is as it was: {reason}',
    'files.downloadFallback': 'A place to save cannot be chosen first here: the file is downloaded and checked, and only then does the browser ask where to save it.' },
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

/*
 * What the search and the Git view keep while the person is elsewhere in the page, one level above them: the search as it was left
 * — its text and choices, the answer on hand, the result selected and where its list was scrolled — and what Git reported, the
 * file selected in it and its diff. A view of the conversation before cannot change it: each view ends with the conversation. Each view changes its own part, and only that. Nothing of it outlives the conversation.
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
  return { views, search: update => part('search', update), git: update => part('git', update), searchScroll };
}

export function RemoteFilesSidebar(props) {
  var t = useT();
  var sid = String(props.sessionId || "");
  var tabInfo = props.useTabInfo();
  var navigation = tabInfo && tabInfo.tab && tabInfo.tab.navigation;
  // The conversation whose files the page shows.
  var shownSession = React.useRef(sid);
  var [dir, setDir] = React.useState(".");
  var [entries, setEntries] = React.useState([]);
  var [loaded, setLoaded] = React.useState(false);
  var [truncated, setTruncated] = React.useState(false);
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
  // The view on the page — the search, or the Git changes — is given here its way to read again, for the app's own refresh.
  var viewHandle = React.useRef(null);
  // The page has three views of one workspace: its files, a search in it, and what Git says has changed. What the search and the
  // Git view keep while the person is elsewhere in the page is kept here, above them; nothing of it outlives the conversation.
  var [pane, setPane] = React.useState('files');
  var workspace = useWorkspaceViews(sid), views = workspace.views;
  // Files that left the page with unsaved edits, by path: what was read, what was typed, and the way each was shown.
  var [kept, setKept] = React.useState({});
  var generation = React.useRef(0);
  var fileRef = React.useRef(null);
  var pageRef = React.useRef(null);
  var editorRef = React.useRef(null);
  // A line a search result named, to be brought into view once its file is shown.
  var wantedLine = React.useRef(null);
  var [found, setFound] = React.useState(0);
  var operationRef = React.useRef("");
  var editorKey = sid + ":" + String(tabInfo && tabInfo.tab && tabInfo.tab.id || "");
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
  // `moved`: the tab has just been moved to another conversation, and what it is asked to show for it is followed whatever was open before.
  function load(path, read, moved) {
    if (!moved && operationRef.current) { setError(t("acp.fileSaving")); return; }
    // An unsaved edit belongs to its file. The file is not read again while it has one — what was typed would be replaced.
    // One kept aside is shown again as it is, with its edits, when it is opened from elsewhere; the one on the page stays, and that is said.
    if (!moved && read && unsaved.includes(path)) {
      if (preview && preview.path === path) { setError(t("acp.unsavedFile")); return; }
      var back = kept[path];
      setKept(withoutKept(kept, path)); setPreview(back.preview); setContent(back.content); setSourceMode(!!back.sourceMode);
      setDir(fileDirectory(path)); setRemotePath(back.preview.remotePath || ""); setError("");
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
      if (!r || !r.ok) {
        if (read && r?.code === 'file_too_large') { keep(); setDir(fileDirectory(path)); setRemotePath(''); setPreview({ path, binary: true, tooLarge: true }); setContent(''); return; }
        setError(formatError(r, t("files.failed"))); return;
      }
      keep();
      setRemotePath(r.remotePath || "");
      if (read) {
        var file = Object.assign({}, r, { path: path, content: String(r.content || ""), viewRevision:version });
        setDir(fileDirectory(path));
        setPreview(file); setContent(file.content); setSourceMode(false);
      } else {
        setDir(path || "."); setEntries(r.entries || []); setLoaded(true); setTruncated(!!r.truncated); setPreview(null); setContent(""); setSourceMode(false);
      }
    });
  }
  React.useEffect(function () {
    // The tab has been moved to another conversation: nothing of the files of the one before stays on the page — not the file that was
    // open nor an edit of it, kept aside or on the page (which could then be saved into the other conversation's workspace), nor a write
    // or an upload still under way for it, whose answer will not be shown here.
    const moved = shownSession.current !== sid;
    if (moved) {
      shownSession.current = sid;
      generation.current++; operationRef.current = ""; setBusy(false);
      setPreview(null); setContent(""); setSourceMode(false); setEntries([]); setLoaded(false); setTruncated(false); setDir("."); setRemotePath(""); setUploadPending(null); setError(""); setTransfer(null); transferRef.current = null;
      setKept({});
    }
    var path = navigation && navigation.params && navigation.params.path;
    load(path || ".", !!path, moved);
  }, [sid, navigation && navigation.revision]);
  // A page that is closed while a file is on its way stops the transfer; the Host then stops ssh, and nothing half done is kept.
  React.useEffect(function () { return function () { transferRef.current?.abort(); }; }, []);
  // The app's refresh — its command, from its menu or its shortcut — asks for what the page shows to be read again: the folder or the file
  // on the page, or what the view on the page keeps. It does here what the page's own refresh button does. The page is asked afresh
  // each time, so it is as it is then, not as it was when the command was registered.
  var refreshNow = React.useRef(null);
  refreshNow.current = function () {
    if (pane !== 'files') { if (viewHandle.current) viewHandle.current(); return; }
    if (busy) return;
    load(preview ? preview.path : dir, !!preview);
  };
  var actions = tabInfo && tabInfo.tab && tabInfo.tab.actions;
  React.useEffect(function () {
    if (!actions) return;
    return actions.bindCommands({ refresh: function () { refreshNow.current(); } });
  }, [actions]);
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
    if (!overwrite && entries.some(function (entry) { return entry.name === file.name; })) {
      setUploadPending(file); return;
    }
    if (operationRef.current) return;
    operationRef.current = "upload";
    setUploadPending(null);
    var path = fileEntryPath(dir, file.name);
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
      load(dir, false);
    }).catch(function (err) {
      if (version !== generation.current) return;
      transferEnded();
      // A transfer that was stopped is said as that; one that broke is a failure, said where a refusal is.
      if (err.code === "cancelled") setNotice(t("files.uploadStopped")); else setError(err.code === "network_error" ? t("files.uploadInterrupted") : String(err.message || err));
    });
  }
  // How a download that saved nothing is said: one that was stopped on its own line, the others as failures — in the words of the
  // Host or of its receipt, of the browser on the file it could not write, or else of the page.
  function downloadFailed(failure) {
    if (failure.code === "cancelled") setNotice(t("files.downloadStopped"));
    else if (failure.code === "interrupted") setError(t("files.downloadInterrupted"));
    else if (failure.code === "unavailable") setError(t("files.downloadNotWritten", { reason: failure.error }));
    else setError(formatError(failure, t("files.downloadUnverified")));
  }
  function download() {
    if (!preview || operationRef.current) return;
    operationRef.current = "download";
    var version = ++generation.current;
    var controller = new AbortController(); transferRef.current = controller;
    var name = preview.path.slice(preview.path.lastIndexOf('/') + 1);
    var url = remoteFileUrl(sid, preview.path, false) + "&receipt=1";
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
        if (err.code === "cancelled") setNotice(t("files.downloadStopped")); else setError(t("files.downloadInterrupted"));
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
      if (refusal?.name === "AbortError") { transferEnded(); setNotice(t("files.downloadStopped")); return; }
      // The browser would not ask where to save (by its own policy, for instance): the file is taken whole and saved by the browser as before.
      takeWhole();
    });
  }
  function stopTransfer() { transferRef.current?.abort(); }
  const view = fileViewState({busy,loaded,preview,entries,error});
  const fileKind = preview ? filePreviewKind(preview.path) : 'text';
  const language = preview ? languageForFile(preview.path) : 'plain';
  let jsonText = null;
  if (fileKind === 'json' && content.length <= HIGHLIGHT_LIMIT) {
    try { jsonText = JSON.stringify(JSON.parse(content), null, 2); } catch { jsonText = null; }
  }
  const jsonView = !sourceMode && !dirty ? jsonText : null;
  const markdownView = fileKind === 'markdown' && !sourceMode && !dirty;
  const codeView = !preview?.binary && !markdownView && !jsonView && language !== 'plain' && !sourceMode && !dirty && content.length <= HIGHLIGHT_LIMIT;
  const canTogglePreview = !preview?.binary && (fileKind === 'markdown' || !!jsonText || (language !== 'plain' && content.length <= HIGHLIGHT_LIMIT));
  const location = preview ? preview.path : dir;
  const displayPath = (remotePath || location).replace(/^\.\//, '');
  const leafStart = displayPath.lastIndexOf('/') + 1;
  const parent = fileParentTarget(dir, preview?.path);
  const action = (kind, label, onClick, disabled = busy || dirty) => h(ui.Button, {
    variant:'ghost', size:'sm', className:'rssh-files-tool', title:label, 'aria-label':label, disabled, onClick,
  }, h(FileActionIcon,{kind}));
  const empty = label => h('div',{className:'rssh-files-empty'},
    busy ? h(ui.StateDot,{state:'ongoing'}) : h(FileGlyph,{directory:!preview,name:preview?.path||dir}), h('p',null,label));
  // A result of the search or a changed file opens here, in the file view, as if it had been opened from the tree — at its line when one is named.
  // The line is remembered with the file it belongs to, so it is waited for while that file is read, whatever else is on screen meanwhile.
  // A file whose unsaved edits are on the page is that file already: it is brought to the line as it is, with them.
  const openFound = result => { setPane('files'); wantedLine.current = { path: result.path, line: result.line ?? null }; setFound(found + 1); if (!(dirty && preview?.path === result.path)) void load(result.path, true); };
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
  return h("section", { ref: pageRef, className: "rssh-session-files", "aria-label": t("agents.filesTitle"), 'aria-busy':busy },
    h('div',{className:'rssh-ws-bar rssh-ws-switch', role:'tablist', 'aria-label':t('files.views')},
      viewButton('files', t('files.view.files')), viewButton('search', t('files.view.search')), viewButton('git', t('files.view.git'))),
    notice ? h('div',{role:'status',className:'rssh-files-notice'},h('span',null,notice),
      h(ui.Button,{size:'sm',variant:'ghost',className:'rssh-files-notice-close','aria-label':t('files.noticeClose'),title:t('files.noticeClose'),onClick:()=>setNotice('')},h(NativeIcon,{name:'close',size:14}))) : null,
    pane==='search' ? h(WorkspaceSearch, { key: 'search:'+sid, sessionId: sid, onOpen: openFound, view: views.search, onView: workspace.search, scroll: workspace.searchScroll, handle: viewHandle }) :
    pane==='git' ? h(WorkspaceGit, { key: 'git:'+sid, sessionId: sid, onOpen: openFound, view: views.git, onView: workspace.git, handle: viewHandle }) :
    h(React.Fragment, null,
    h('div',{className:'rssh-files-toolbar'},
      h('nav',{className:'rssh-files-location','aria-label':t('files.location')},
        h(ui.Button,{variant:'ghost',size:'sm',className:'rssh-files-root',title:t('files.root'),'aria-label':t('files.root'),disabled:busy||location==='.',onClick:()=>load('.',false)},
          h(FileGlyph,{directory:true,name:''}),h('span',{className:'rssh-files-root-label'},t('files.root'))),
        location!=='.' ? h('span',{'aria-hidden':true},'/') : null,
        location!=='.' ? h('span',{className:'rssh-files-path',title:displayPath,'aria-current':'page'},
          h('span',{className:'rssh-files-path-parent'},displayPath.slice(0,leafStart)),h('span',{className:'rssh-files-path-leaf'},displayPath.slice(leafStart))) : null),
      h('div',{className:'rssh-files-tools'},
        action('refresh',t('agents.refresh'),()=>load(preview?preview.path:dir,!!preview)),
        action('up',t('agents.parent'),()=>load(parent,false),busy||parent===null),
        action('upload',t('agents.upload'),()=>fileRef.current.click(),busy||anyDirty))),
    h("input", { ref: fileRef, type: "file", hidden: true, onChange: function (e) {
      var file = e.target.files && e.target.files[0]; e.target.value = ""; upload(file, false);
    } }),
    error ? h('div',{role:'alert',className:'rssh-files-feedback'},h('span',null,error),
      !dirty ? h(ui.Button,{size:'sm',variant:'ghost',disabled:busy,onClick:()=>load(lastRequest.current.path,lastRequest.current.read)},t('files.retry')) : null) : null,
    view==='preview' ? h('div',{className:'rssh-file-document'},
      h('div',{className:'rssh-files-document-bar'},
        h('span',{className:'rssh-files-document-meta'},
          dirty ? h('span',{className:'rssh-files-dirty'},t('files.modified')) : formatFileSize(preview.size)),
        h('div',{className:'rssh-files-document-actions'},
          canTogglePreview ? h(ui.Button,{variant:'ghost',size:'sm',disabled:busy||dirty,onClick:()=>setSourceMode(value=>!value)},
            t(sourceMode?'files.preview':'files.edit')) : null,
          !preview.binary ? h(ui.Button,{variant:dirty?'primary':'ghost',size:'sm',disabled:busy||!dirty,onClick:save},t('acp.saveFile')) : null,
          dirty ? h(ui.Button,{variant:'ghost',size:'sm',disabled:busy,onClick:()=>setContent(preview.content)},t('acp.discardFile')) : null,
          // Where to save is asked for first; the file is then written there as it arrives and kept only if what the Host read says it arrived intact.
          h(ui.Button,{variant:'ghost',size:'sm',className:'rssh-files-tool',disabled:busy,onClick:download,title:t('agents.download'),'aria-label':t('agents.download')},h(FileActionIcon,{kind:'download'})))),
      preview.binary
        ? (!preview.tooLarge && fileKind === 'image'
          ? h('div',{className:'rssh-files-image-view'},h('img',{key:preview.viewRevision,className:'rssh-files-image',src:remoteFileUrl(sid,preview.path,true),alt:preview.path,onError:()=>setError(t('files.imageFailed'))}))
          : empty(t(preview.tooLarge?'acp.previewTooLarge':'agents.binary')))
        : markdownView
          ? h('div',{className:'rssh-files-markdown'},h(ui.MarkdownText,{text:content,labels:{}}))
          : jsonView !== null
            ? h(SyntaxPreview,{text:jsonView,language:'json',label:preview.path})
            : codeView
              ? h(SyntaxPreview,{text:content,language,label:preview.path})
              : h('textarea',{ref:editorRef,className:'rssh-file-editor',value:content,readOnly:busy,'aria-label':preview.path,spellCheck:false,wrap:'off',onChange:event=>setContent(event.target.value)}))
      : view==='loading' ? empty(t('agents.loading'))
      : view==='error' ? empty(t('files.failed'))
      : view==='empty' ? empty(t('files.empty'))
      : h('div',{className:'rssh-files-list','aria-label':t('agents.filesTitle')},entries.map(entry=>{
        const path=fileEntryPath(dir,entry.name);
        // A file with unsaved edits says so where it is listed; opening it shows it with them.
        return h(ui.Button,{key:entry.name,variant:'ghost',className:'rssh-files-row',title:entry.name,disabled:busy,onClick:()=>load(path,entry.type!=='directory')},
          h('span',{className:'rssh-files-glyph'},h(FileGlyph,{directory:entry.type==='directory',name:entry.name})),
          h('span',{className:'rssh-files-name'},entry.name),unsaved.includes(path)?h('span',{className:'rssh-files-dirty'},t('files.modified')):null,
          entry.type==='file'?h('span',{className:'rssh-files-size'},formatFileSize(entry.size)):null);
      })),
    h('div',{className:'rssh-files-footer',role:'status'},
      // While a file moves, how far it has got is shown only once the browser has counted both numbers; never an estimate.
      transfer ? h(React.Fragment,null,h(ui.StateDot,{state:'ongoing'}),
          t(transfer.kind==='upload'?'files.uploading':'files.downloading',{name:transfer.name}),
          Number.isSafeInteger(transfer.loaded) && Number.isSafeInteger(transfer.total) && transfer.total>0 && transfer.loaded<=transfer.total
            ? h(React.Fragment,null,h('progress',{className:'rssh-files-transfer-progress',max:transfer.total,value:transfer.loaded,'aria-label':t('files.transferProgress')}),
              h('span',{className:'rssh-files-transfer-counts'},formatFileSize(transfer.loaded),' / ',formatFileSize(transfer.total))) : null,
          h(ui.Button,{variant:'ghost',size:'sm',className:'rssh-files-transfer-stop',onClick:stopTransfer},t('acp.stop')))
        : busy ? h(React.Fragment,null,h(ui.StateDot,{state:'ongoing'}),t(operationRef.current?'acp.fileSaving':'agents.loading'))
        : preview ? (dirty?t('files.modified'):preview.binary?'':t('files.saved'))
        : loaded ? (truncated?t('files.truncated'):t('files.items',{count:entries.length})) : ''),
    uploadPending ? h(ui.Modal, { open: true, title: t("acp.overwriteFile"), closeLabel: t("acp.close"),
      onClose: function () { setUploadPending(null); }, footer: h(React.Fragment, null,
        h(ui.Button, { variant: "outline", onClick: function () { setUploadPending(null); } }, t("acp.close")),
        h(ui.Button, { variant: "primary", onClick: function () { upload(uploadPending, true); } }, t("acp.overwriteFile")))
    }, uploadPending.name) : null
    ));
}
