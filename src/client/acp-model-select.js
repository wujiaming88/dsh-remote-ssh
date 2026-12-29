// ACP adaptation of native ModelSelect: one model+effort trigger and a two-pane
// menu. Protocol configIds stay independent; only the presentation is combined.
import React from 'react';
import {h,ui,NativeIcon,Select,useT} from './shared.js';
import {PermissionIcon} from './composer-controls.js';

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

// Uncommon per-Agent configuration options (for example Claude's `ultracode` or
// Codex's `collaboration_mode`) stay behind one compact settings button instead
// of occupying the composer row. The menu names each option, shows its current
// value, and explains each choice from the adapter's own description.
export function AcpAdvancedConfig({options,onChange}) {
  const t=useT();
  const [open,setOpen]=React.useState(false),[pane,setPane]=React.useState(null),[rootFocus,setRootFocus]=React.useState(null);
  const current=pane?options.find(option=>option.configId===pane):null;
  const valueLabel=option=>option.options.find(choice=>choice.id===option.value)?.label||option.value||'';
  const summary=options.map(option=>`${option.label}: ${valueLabel(option)}`).join(' · ');
  const close=()=>{setOpen(false);setPane(null);setRootFocus(null);};
  const drill=(event,configId)=>{event.preventDefault();event.stopPropagation();setRootFocus(configId);setPane(configId);};
  const trigger=h(ui.Button,{variant:'ghost',size:'sm',disabled:options.every(option=>option.disabled),className:'rssh-advanced-config',
    'aria-label':`${t('acp.moreSettings')}: ${summary}`,'aria-haspopup':'menu','aria-expanded':open,title:`${t('acp.moreSettings')}: ${summary}`,
    onClick:()=>{if(open)close();else{setRootFocus(null);setPane(null);setOpen(true);}}},
    h(NativeIcon,{name:'settings',size:16}));
  const rootItems=options.map(option=>({id:option.configId,label:option.label,
    trailing:h(React.Fragment,null,h('span',{className:'rssh-model-select-cellValue'},valueLabel(option)),h(NativeIcon,{name:'chevron-right',size:12})),
    onClick:event=>drill(event,option.configId)}));
  const choiceItems=current?[...current.options.map(choice=>({id:choice.id,label:choice.label,...(choice.description?{description:choice.description}:{})})),
    ...(current.note?[{id:'__note-rule',type:'separator'},{id:'__note',type:'note',label:current.note}]:[])]:[];
  return h(ui.Menu,{open,items:current?choiceItems:rootItems,selectedId:current?current.value:undefined,
    align:'end',className:'rssh-advanced-config-menu',focusKey:current?current.configId:'root',focusItemId:current?undefined:rootFocus,anchor:trigger,onClose:close,
    'aria-label':current?current.label:t('acp.moreSettings'),
    onKeyDown:event=>{if(current&&(event.key==='Escape'||event.key==='Tab'&&event.shiftKey)){event.preventDefault();event.stopPropagation();setPane(null);}},
    onSelect:id=>{if(!current)return;onChange(current.configId,id,current.boolean);close();}});
}

// The two seats of a composer that show, and let be changed, what a conversation
// runs with: its permission mode and its model, with whatever else the adapter
// lets be chosen beside them. Every composer of the plugin is given them from
// here — a conversation's own and a side chat's — so they are built one way.
// What the adapter did not report has no seat: an Agent without permission
// modes shows none, rather than a mode made up for it.
//   action(method, payload) sends a change to the Host for that conversation.
export function composerSeats(configuration, action) {
  const simple = configuration.selectors.filter(item => !item.advanced);
  const extra = configuration.selectors.filter(item => item.advanced);
  const controls = simple.map(({key, configId, boolean, ...props}) =>
    h(Select, {...props, key, onChange:value=>action('acpSetConfig',{configId,value:boolean?value==='true':value})}));
  if (configuration.modelSelection) controls.unshift(h(AcpModelSelect, {...configuration.modelSelection, key: 'model-selection',
    onChange:(configId,value)=>action('acpSetConfig',{configId,value})}));
  const modes = configuration.permission ? h(Select, {...configuration.permission,
    className: 'rssh-permission-select', align: 'start', icon: h(PermissionIcon),
    onChange:modeId=>action('acpSetMode',{modeId})}) : null;
  const advanced = extra.length ? h(AcpAdvancedConfig, { key: 'advanced-config', options: extra,
    onChange: (configId, value, boolean) => action('acpSetConfig', { configId, value: boolean ? value === 'true' : value }) }) : null;
  return { controls, modes, advanced };
}
