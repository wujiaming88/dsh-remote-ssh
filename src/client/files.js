import {HTTP_BASE} from '../../lib/protocol.js';
import React from "react";
import {h,ui,api,useT,formatError,FileGlyph,NativeIcon} from "./shared.js";
import {fileParentTarget} from './ui-pure.js';
import {formatFileSize,fileEntryPath,fileDirectory,fileViewState} from './files-model.js';
import {filePreviewKind} from './file-type-model.js';
import {HIGHLIGHT_LIMIT,languageForFile} from './syntax-highlight.js';
import {SyntaxPreview} from './syntax-preview.js';
import { WorkspaceSearch } from './files-search.js';
import { WorkspaceGit } from './files-git.js';
export const messages = {
  zh: { 'files.root': '工作区', 'files.location': '当前位置', 'files.empty': '此目录为空', 'files.failed': '无法读取远端文件',
    'files.retry': '重试读取', 'files.modified': '未保存', 'files.saved': '已保存', 'files.items': '{count} 项',
    'files.truncated': '仅显示前 2000 项，请进入子目录继续浏览。', 'files.imageFailed': '图片预览加载失败，可尝试刷新或下载。', 'files.edit': '编辑源码', 'files.preview': '预览', 'files.views': '工作区视图', 'files.view.files': '文件', 'files.view.search': '搜索', 'files.view.git': 'Git 改动', 'files.openTerminal': '远端终端', 'files.openingTerminal': '正在打开…',
    'files.terminalUnavailable': '远端终端此时不可用：这个 DSH 没有提供终端面板。', 'files.terminalNotOffered': '远端终端没有打开：DSH 的终端服务没有列出远端 shell。',
    'files.terminalBackendFailed': '远端终端此时不可用：插件的后端没有给出终端的状态。', 'files.terminalNotRegistered': '远端终端此时不可用：远端 shell 还没有登记到 DSH 的终端服务里，请重新打开这个页面。',
    'files.terminalServiceFailed': '远端终端没有打开：DSH 的终端服务没有给出可用的 shell。', 'files.terminalTabFailed': '远端终端没有打开：DSH 没有能打开终端标签页的位置。',
    'files.terminalNotStarted': '远端终端没有在 10 秒内启动。可以打开右侧的终端面板，点「新建终端」旁的箭头，选择 remote-ssh。', 'files.terminalFailed': '远端终端没有打开。', 'files.noticeClose': '关闭提示' },
  en: { 'files.root': 'Workspace', 'files.location': 'Current location', 'files.empty': 'This directory is empty', 'files.failed': 'Could not read remote files',
    'files.retry': 'Retry loading', 'files.modified': 'Unsaved', 'files.saved': 'Saved', 'files.items': '{count} items',
    'files.truncated': 'Showing the first 2,000 entries. Open a subdirectory to browse further.', 'files.imageFailed': 'Image preview could not load. Try refreshing or downloading.', 'files.edit': 'Edit source', 'files.preview': 'Preview', 'files.views': 'Workspace views', 'files.view.files': 'Files', 'files.view.search': 'Search', 'files.view.git': 'Git changes', 'files.openTerminal': 'Remote terminal', 'files.openingTerminal': 'Opening…',
    'files.terminalUnavailable': 'The remote terminal is not available here: this DSH has no terminal panel.', 'files.terminalNotOffered': 'The remote terminal did not open: the terminal service of DSH does not list the remote shell.',
    'files.terminalBackendFailed': 'The remote terminal is not available here: the plugin\'s own backend gave no terminal status.', 'files.terminalNotRegistered': 'The remote terminal is not available here: the remote shell is not registered with the terminal service of DSH; reopen this page.',
    'files.terminalServiceFailed': 'The remote terminal did not open: the terminal service of DSH gave no usable shell.', 'files.terminalTabFailed': 'The remote terminal did not open: DSH has no place to open a terminal tab.',
    'files.terminalNotStarted': 'The remote terminal did not start within 10 s. Open the terminal panel on the right, click the arrow beside “New terminal” and choose remote-ssh.', 'files.terminalFailed': 'The remote terminal did not open.', 'files.noticeClose': 'Dismiss' },
};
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
  // A word about the page itself, such as why the remote terminal did not open: its own line, not a failed directory listing.
  var [notice, setNotice] = React.useState('');
  var [openingTerminal, setOpeningTerminal] = React.useState(false);
  // The page has three views of one workspace: its files, a search in it, and what Git says has changed.
  var [pane, setPane] = React.useState('files');
  var generation = React.useRef(0);
  var fileRef = React.useRef(null);
  var pageRef = React.useRef(null);
  var editorRef = React.useRef(null);
  // A line a search result named, to be brought into view once its file is shown.
  var wantedLine = React.useRef(null);
  var operationRef = React.useRef("");
  var editorKey = sid + ":" + String(tabInfo && tabInfo.tab && tabInfo.tab.id || "");
  var dirty = preview && !preview.binary && content !== preview.content;
  React.useLayoutEffect(function () {
    remoteFileEditors.set(editorKey, { blocked: !!dirty || operationRef.current === "write" || operationRef.current === "upload",
      // Why the tab stays open is said: what is unsaved, or the write or upload still under way.
      notify: function () { setError(dirty ? t("acp.unsavedFile") : t("acp.fileSaving")); } });
    return function () { remoteFileEditors.delete(editorKey); };
  }, [editorKey, dirty, busy]);
  // A word about having to wait — for unsaved edits, or for a write or upload under way — is taken back once neither holds,
  // so the page never goes on saying a file is unsaved after it has been saved or its edit discarded.
  React.useEffect(function () {
    if (dirty || busy) return;
    setError(function (message) { return message === t("acp.unsavedFile") || message === t("acp.fileSaving") ? "" : message; });
  }, [dirty, busy]);
  React.useEffect(function () {
    if (!dirty) return;
    function preventUnload(event) { event.preventDefault(); event.returnValue = ""; }
    window.addEventListener("beforeunload", preventUnload);
    return function () { window.removeEventListener("beforeunload", preventUnload); };
  }, [dirty]);
  // `moved`: the tab has just been moved to another conversation, and what it is asked to show for it is followed whatever was open before.
  function load(path, read, moved) {
    if (!moved && (operationRef.current === "write" || operationRef.current === "upload")) { setError(t("acp.fileSaving")); return; }
    if (!moved && dirty) { setError(t("acp.unsavedFile")); return; }
    lastRequest.current = {path:path || ".",read:!!read};
    var version = ++generation.current;
    setBusy(true); setError("");
    api("sessionFiles", { sessionId: sid, action: read ? "read" : "list", path: path || "." }).then(function (r) {
      if (version !== generation.current) return;
      setBusy(false);
      if (!r || !r.ok) {
        if (read && r?.code === 'file_too_large') { setDir(fileDirectory(path)); setRemotePath(''); setPreview({ path, binary: true, tooLarge: true }); setContent(''); return; }
        setError(formatError(r, t("agents.detectFailed"))); return;
      }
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
    // open, nor an edit of it (which could then be saved into the other conversation's workspace), nor a write or an upload still under
    // way for it, whose answer will not be shown here.
    const moved = shownSession.current !== sid;
    if (moved) {
      shownSession.current = sid;
      generation.current++; operationRef.current = ""; setBusy(false);
      setPreview(null); setContent(""); setSourceMode(false); setEntries([]); setLoaded(false); setTruncated(false); setDir("."); setRemotePath(""); setUploadPending(null); setError("");
    }
    var path = navigation && navigation.params && navigation.params.path;
    load(path || ".", !!path, moved);
  }, [sid, navigation && navigation.revision]);
  React.useEffect(function () { return function () { generation.current++; }; }, [sid]);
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
  function upload(file, overwrite) {
    if (!file || busy || dirty) return;
    if (!overwrite && entries.some(function (entry) { return entry.name === file.name; })) {
      setUploadPending(file); return;
    }
    if (operationRef.current) return;
    operationRef.current = "upload";
    setUploadPending(null);
    var path = fileEntryPath(dir, file.name);
    var version = ++generation.current;
    setBusy(true); setError("");
    fetch(HTTP_BASE + "/session-upload?sessionId=" + encodeURIComponent(sid) + "&path=" + encodeURIComponent(path) +
      (overwrite ? "&overwrite=true" : ""), {
      method: "POST", body: file, headers: { "x-requested-with": "XMLHttpRequest" }
    }).then(function (response) { return response.json(); }).then(function (result) {
      if (version !== generation.current) return;
      operationRef.current = ""; setBusy(false);
      if (!result || !result.ok) { setError(formatError(result, t("agents.upload"))); return; }
      load(dir, false);
    }).catch(function (err) {
      if (version !== generation.current) return;
      operationRef.current = ""; setBusy(false); setError(String(err.message || err));
    });
  }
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
  const openFound = result => { setPane('files'); wantedLine.current = { path: result.path, line: result.line ?? null }; void load(result.path, true); };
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
  }, [preview, busy, content]);
  const viewButton = (value, label) => h(ui.Button, { size:'sm', variant:'ghost', className:'rssh-ws-toggle', role:'tab', 'aria-selected': pane===value,
    disabled: busy || dirty, onClick: () => setPane(value) }, label);
  return h("section", { ref: pageRef, className: "rssh-session-files", "aria-label": t("agents.filesTitle"), 'aria-busy':busy },
    h('div',{className:'rssh-ws-bar rssh-ws-switch', role:'tablist', 'aria-label':t('files.views')},
      viewButton('files', t('files.view.files')), viewButton('search', t('files.view.search')), viewButton('git', t('files.view.git')),
      props.openTerminal ? h(ui.Button,{size:'sm',variant:'ghost',className:'rssh-ws-toggle rssh-ws-terminal',title:t('files.openTerminal'),'aria-label':t('files.openTerminal'),
        disabled: busy || dirty || openingTerminal, onClick: () => { setNotice(''); setOpeningTerminal(true); Promise.resolve(props.openTerminal(sid, setNotice)).finally(() => setOpeningTerminal(false)); }},
        openingTerminal ? h(ui.StateDot, { state: 'ongoing' }) : h(NativeIcon, { name: 'terminal', size: 15 }), t(openingTerminal ? 'files.openingTerminal' : 'files.openTerminal')) : null),
    notice ? h('div',{role:'status',className:'rssh-files-notice'},h('span',null,notice),
      h(ui.Button,{size:'sm',variant:'ghost',className:'rssh-files-notice-close','aria-label':t('files.noticeClose'),title:t('files.noticeClose'),onClick:()=>setNotice('')},h(NativeIcon,{name:'close',size:14}))) : null,
    pane==='search' ? h(WorkspaceSearch, { key: 'search:'+sid, sessionId: sid, onOpen: openFound }) :
    pane==='git' ? h(WorkspaceGit, { key: 'git:'+sid, sessionId: sid, onOpen: openFound }) :
    h(React.Fragment, null,
    h('div',{className:'rssh-files-toolbar'},
      h('nav',{className:'rssh-files-location','aria-label':t('files.location')},
        h(ui.Button,{variant:'ghost',size:'sm',className:'rssh-files-root',title:t('files.root'),'aria-label':t('files.root'),disabled:busy||dirty||location==='.',onClick:()=>load('.',false)},
          h(FileGlyph,{directory:true,name:''}),h('span',{className:'rssh-files-root-label'},t('files.root'))),
        location!=='.' ? h('span',{'aria-hidden':true},'/') : null,
        location!=='.' ? h('span',{className:'rssh-files-path',title:displayPath,'aria-current':'page'},
          h('span',{className:'rssh-files-path-parent'},displayPath.slice(0,leafStart)),h('span',{className:'rssh-files-path-leaf'},displayPath.slice(leafStart))) : null),
      h('div',{className:'rssh-files-tools'},
        action('refresh',t('agents.refresh'),()=>load(preview?preview.path:dir,!!preview)),
        action('up',t('agents.parent'),()=>load(parent,false),busy||dirty||parent===null),
        action('upload',t('agents.upload'),()=>fileRef.current.click()))),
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
          h('a',{className:'rssh-native-button rssh-native-button-sm rssh-native-button-ghost rssh-files-tool','data-variant':'ghost',href:remoteFileUrl(sid,preview.path,false),download:'',title:t('agents.download'),'aria-label':t('agents.download')},h(FileActionIcon,{kind:'download'})))),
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
        return h(ui.Button,{key:entry.name,variant:'ghost',className:'rssh-files-row',title:entry.name,disabled:busy,onClick:()=>load(path,entry.type!=='directory')},
          h('span',{className:'rssh-files-glyph'},h(FileGlyph,{directory:entry.type==='directory',name:entry.name})),
          h('span',{className:'rssh-files-name'},entry.name),entry.type==='file'?h('span',{className:'rssh-files-size'},formatFileSize(entry.size)):null);
      })),
    h('div',{className:'rssh-files-footer',role:'status'},
      busy ? h(React.Fragment,null,h(ui.StateDot,{state:'ongoing'}),t(operationRef.current?'acp.fileSaving':'agents.loading'))
        : preview ? (dirty?t('files.modified'):preview.binary?'':t('files.saved'))
        : loaded ? (truncated?t('files.truncated'):t('files.items',{count:entries.length})) : ''),
    uploadPending ? h(ui.Modal, { open: true, title: t("acp.overwriteFile"), closeLabel: t("acp.close"),
      onClose: function () { setUploadPending(null); }, footer: h(React.Fragment, null,
        h(ui.Button, { variant: "outline", onClick: function () { setUploadPending(null); } }, t("acp.close")),
        h(ui.Button, { variant: "primary", onClick: function () { upload(uploadPending, true); } }, t("acp.overwriteFile")))
    }, uploadPending.name) : null
    ));
}
