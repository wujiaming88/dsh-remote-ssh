// ACP adaptation of native ModelSelect: one model+effort trigger and a two-pane
// menu. Protocol configIds stay independent; only the presentation is combined.
import React from 'react';
import {h,ui,NativeIcon} from './shared.js';

// `resolvedModel` is the model the adapter says is actually answering, when that
// differs from the selected option's name. Claude Code offers a single option
// called "Default" for every Session and resolves it to a different model each
// time. The native seat carries no second line, so the resolved name goes where
// the native seat puts extra text: the trigger's `title`. The visible label is
// unchanged — it is still the option the reader chose.
export function AcpModelSelect({label,configId,value,options,reasoning,disabled,onChange,resolvedModel=null}) {
  const [open,setOpen]=React.useState(false),[pane,setPane]=React.useState('root'),[rootFocus,setRootFocus]=React.useState(null);
  const selected=options.find(option=>option.id===value),effort=reasoning?.options.find(option=>option.id===reasoning.value);
  const modelLabel=selected?.label||value||label,effortLabel=effort?.label||reasoning?.value||'';
  const title=effortLabel?`${modelLabel} · ${effortLabel}`:modelLabel;
  // Only when it says something the label does not: a codex endpoint id is its
  // own option name, and repeating it would be noise.
  const described=resolvedModel&&resolvedModel!==modelLabel&&resolvedModel!==value?`${title} · ${resolvedModel}`:title;
  const close=()=>{setOpen(false);setPane('root');setRootFocus(null);};
  const drill=(event,next)=>{
    event.preventDefault();event.stopPropagation();
    if(next==='models'||next==='reasoning')setRootFocus(`__${next}`);
    setPane(next);
  };
  const trigger=h(ui.Button,{variant:'ghost',size:'sm',disabled,className:'rssh-selector rssh-model-select',
    'aria-label':reasoning?`${label} / ${reasoning.label}: ${title}`:`${label}: ${title}`,
    'aria-haspopup':'menu','aria-expanded':open,title:described,onClick:()=>{if(open)close();else{setRootFocus(null);setPane('root');setOpen(true);}}},
    h(NativeIcon,{name:'stats',size:16,className:'rssh-model-select-icon'}),
    h('span',{className:'rssh-selector-label rssh-model-select-model'},modelLabel),
    effortLabel?h('span',{className:'rssh-model-select-effort'},effortLabel):null,
    h(ui.IconChevronDownOutlineRegular,{size:14}));
  const rootItems=[
    {id:'__models',label,trailing:h(React.Fragment,null,h('span',{className:'rssh-model-select-cellValue'},modelLabel),h(NativeIcon,{name:'chevron-right',size:12})),onClick:event=>drill(event,'models')},
    ...(reasoning?[{id:'__reasoning',label:reasoning.label,trailing:h(React.Fragment,null,h('span',{className:'rssh-model-select-cellValue'},effortLabel),h(NativeIcon,{name:'chevron-right',size:12})),onClick:event=>drill(event,'reasoning')}]:[]),
  ];
  const items=pane==='root'?rootItems:pane==='models'?options:reasoning?.options||[];
  return h(ui.Menu,{open,items,selectedId:pane==='models'?value:pane==='reasoning'?reasoning?.value:undefined,
    align:'end',className:'rssh-model-select-menu',focusKey:pane,focusItemId:pane==='root'?rootFocus:undefined,anchor:trigger,onClose:close,
    'aria-label':pane==='root'?title:pane==='models'?label:reasoning?.label,
    onKeyDown:event=>{if(pane!=='root'&&(event.key==='Escape'||event.key==='Tab'&&event.shiftKey))drill(event,'root');},
    onSelect:id=>{
      if(pane==='models')onChange(configId,id);
      else if(pane==='reasoning')onChange(reasoning.configId,id);
      close();
    }});
}
