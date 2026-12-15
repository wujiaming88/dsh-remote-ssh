// COPY/ADAPT: DSH 0.3.0-rc.1 — dsh-client-ui-tool/src/client/tool/components/ToolRow.tsx (SHA-256
// 7dc388f0c18663bd095231d747f59400d85e70655b91750842ab4a62be1ac321) for what a row shows,
// dsh-client-ui-tool/src/client/tool/components/ExitCodeBadge.tsx (cd3285d1d3caab3cf463ed64827e3aeebca3374ec54030e3f3d87a14d0e551b5)
// for the badge a failing command's row ends with, and
// dsh-client-ui-primitives/src/client/DisclosureRow.tsx (a6ca39cd4bd25b4793b61b0aac72af792a22fe2238f099e235f0357936fbc399)
// and TextShimmer.tsx (cb0b790427903a35f90fef96d1453e36220a0d3054ed0af61202428c3124bbfe) for how it is built.
// Not drawn, because the Agent reports none of it over ACP: a diff's added/removed line counts (ToolRow's diffStat),
// an interrupted row's warning colour (stoppedSummary) and a trailing summary suffix. See native-tool-row.css.
// The native row is a div role=button, NOT a button containing a file button.
// OwnedDisclosure retains state, lazy mounting and reading/scroll ownership.
import React from 'react';
import {h,ui,NativeIcon} from './shared.js';

export function nativeToolFileTarget({summary,path,pathLabel,failed,onOpenOutput}) {
  return !failed && typeof path==='string' && path!=='' && summary===pathLabel && typeof onOpenOutput==='function' ? path : undefined;
}
export function nativeToolRowKeyDown(event,toggle) {
  if(event.target!==event.currentTarget)return;
  if(event.key==='Enter'||event.key===' '){event.preventDefault();toggle(event);}
}
export function nativeToolFileKeyDown(event) {
  if(event.key==='Enter'||event.key===' ')event.stopPropagation();
}

// `line`, when the location names one a file has, goes with the path to the file: the file opens at that line.
// `exitLabel`: how the command ended, when the Agent reported an exit that failed (bash-sample.tsx: a failing exit is drawn as a badge
// at the row's end and the summary stays the description; without one the summary gives way to the error).
export function NativeToolRow({title,summary,icon,running,failed,status,exitLabel,open,id,trigger,toggle,hidden,path,pathLabel,line,onOpenOutput,compact=false}) {
  const target=nativeToolFileTarget({summary,path,pathLabel,failed,onOpenOutput});
  // The decorative duplicate contains only text, never a second interactive link, and no badge.
  function content(decoration=false) {
    return h('span',{className:'rssh-native-tool-content'+(decoration?' rssh-native-tool-highlight':'')},
      h('span',{className:'rssh-native-tool-title',title:decoration?undefined:title},title),
      summary?h(React.Fragment,null,
        h('span',{className:'rssh-native-tool-sep','data-shimmer-decoration':true,'aria-hidden':true}),
        !decoration&&target!==undefined?h('button',{type:'button',className:'rssh-native-tool-file-link',title:summary,
          onClick:event=>{event.stopPropagation();onOpenOutput(target,line);},onKeyDown:nativeToolFileKeyDown},summary)
          :h('span',{className:'rssh-native-tool-summary'+(failed&&!exitLabel?' rssh-native-tool-error-summary':''),title:decoration?undefined:summary},summary)):null,
      // ExitCodeBadge.tsx: a neutral tag with a failure dot, drawn once and never in the shimmering copy.
      !decoration&&exitLabel?h(ui.Tag,{tone:'neutral',className:'rssh-native-tool-exit-badge'},
        h('span',{className:'rssh-native-tool-exit-dot','aria-hidden':true}),exitLabel):null);
  }
  return h('div',{className:'rssh-native-tool-header','data-disclosure-header':true,hidden},
    status?h('span',{className:'rssh-flow-sr'},status):null,
    h('div',{ref:trigger,className:'rssh-native-tool-row',role:'button',tabIndex:0,'aria-expanded':open,'aria-controls':id,
      'data-disclosure-row':true,'data-expandable':true,'data-compact':compact?'':undefined,onClick:toggle,onKeyDown:event=>nativeToolRowKeyDown(event,toggle)},
      h('span',{className:'rssh-native-tool-leading','aria-hidden':true},
        open?h(NativeIcon,{name:'chevron-up',size:14}):h(React.Fragment,null,
          h('span',{className:'rssh-native-tool-icon-idle'},icon),
          h(NativeIcon,{name:'chevron-down',size:14,className:'rssh-native-tool-chevron-hover'}))),
      h('span',{className:'rssh-native-tool-shimmer','data-shimmer':running||undefined},content(),
        running?h('span',{className:'rssh-native-tool-decoration','aria-hidden':true,inert:true},
          h('span',{className:'rssh-native-tool-sweep'},content(true))):null)));
}
