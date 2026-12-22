import { ACP_AGENT_IDS, ACP_AGENTS } from '../../lib/acp-agents.js';
import React from 'react';
import { api, useT, ui, formatError, NativeIcon, Select } from './shared.js';
import { AgentMark } from './agent-mark.js';
import { css as formCss } from './workspaces.js';
import { sessionBackendPayload, createSessionSelection, permissionValuesForAgent, permissionMessageKey, permissionScopeKey, sessionFormForAgent } from './session-setup-model.js';

const h = React.createElement;
export const messages = {
  zh: {
    'session.setup.loading': '正在读取远端会话',
    'session.setup.loadingHint': '正在确认工作区与会话配置。',
    'session.setup.loadFailed': '无法读取远端会话配置',
    'session.setup.title': '新建远端会话',
    'session.setup.description': '选择 Agent 和权限',
    'session.setup.agentField': 'Agent',
    'session.setup.permissionField': '权限模式',
    'session.setup.choose': '请选择 Agent',
    'session.setup.invalid': '请选择 Agent 和有效的权限模式。',
    'session.setup.start': '开始会话',
    'session.setup.fixed': '开始后不可更换 Agent。',
    'session.setup.new': '新建会话',
    'session.setup.newHint': '在同一工作区新建独立会话，重新选择 Agent；当前会话保留。',
    'session.setup.archived': '此会话已归档，请先取消归档再选择 Agent。',
    'session.setup.workspace': '远端工作区',
    'session.setup.pi.default': 'Pi 自主工具策略',
    'session.setup.piPermission': 'Pi 使用自身的工具策略；不提供 ACP 权限模式切换。',
    'session.setup.traecli.default': 'TRAE 自身的审批策略 · 修改前询问',
    'session.setup.traecli.plan': 'Plan · 只读规划',
    'session.setup.traecli.bypass': '完全访问 · 跳过审批',
    'session.setup.codex.plan': '仅可查看',
    'session.setup.codex.acceptEdits': '工作区内修改',
    'session.setup.codex.bypass': '完全权限',
    // Hermes' three modes, each as it describes it: they differ in what asks before a file is edited, and in nothing else.
    'session.setup.hermes.default': 'Default · 修改前询问',
    'session.setup.hermes.acceptEdits': 'Accept Edits · 自动允许工作区内的文件修改',
    'session.setup.hermes.bypass': "Don't Ask · 本会话的文件修改不再询问",
    'session.setup.modeScopeEdits': 'Hermes 的权限模式只管文件修改；终端命令是否先询问，由 Hermes 自己的配置决定。',
    // The mode is named as the Agent names it, which is what the selector and the checkbox say.
    'session.setup.riskTitle': '确认启用「{mode}」？',
    'session.setup.confirmRisk': '确认启用',
    'session.setup.riskAcknowledge': '我理解风险，确认启用 {mode}',
  },
  en: {
    'session.setup.loading': 'Loading remote session',
    'session.setup.loadingHint': 'Checking workspace and session configuration.',
    'session.setup.loadFailed': 'Could not load remote session configuration',
    'session.setup.title': 'New remote session',
    'session.setup.description': 'Choose an Agent and permissions',
    'session.setup.agentField': 'Agent',
    'session.setup.permissionField': 'Permission mode',
    'session.setup.choose': 'Choose an Agent',
    'session.setup.invalid': 'Choose an Agent and a valid permission mode.',
    'session.setup.start': 'Start session',
    'session.setup.fixed': 'The Agent cannot be changed after starting.',
    'session.setup.new': 'New session',
    'session.setup.newHint': 'Create a separate session in this workspace and choose its Agent. The current session is preserved.',
    'session.setup.archived': 'This session is archived. Unarchive it before choosing an Agent.',
    'session.setup.workspace': 'Remote workspace',
    'session.setup.pi.default': 'Pi tool policy',
    'session.setup.piPermission': 'Pi uses its own tool policy; ACP permission mode switching is not available.',
    'session.setup.traecli.default': "TRAE's own approval policy · asks before changes",
    'session.setup.traecli.plan': 'Plan · read-only planning',
    'session.setup.traecli.bypass': 'Full Access · skips approvals',
    'session.setup.codex.plan': 'Read Only',
    'session.setup.codex.acceptEdits': 'Workspace Write',
    'session.setup.codex.bypass': 'Full access',
    'session.setup.hermes.default': 'Default · asks before edits',
    'session.setup.hermes.acceptEdits': 'Accept Edits · auto-allow workspace and temp-dir edits',
    'session.setup.hermes.bypass': "Don't Ask · auto-allow file edits for this session",
    'session.setup.modeScopeEdits': "Hermes' permission modes cover file edits only; whether a terminal command asks first is set in Hermes' own configuration.",
    'session.setup.riskTitle': 'Enable "{mode}"?',
    'session.setup.confirmRisk': 'Enable',
    'session.setup.riskAcknowledge': 'I understand the risks and want to enable {mode}',
  },
};
const css = `
.rssh-session-setup{flex:1;min-height:0;overflow:auto;padding:32px 24px;display:flex;align-items:safe center;justify-content:center}
.rssh-session-setup-form{width:100%;max-width:var(--dsh-composer-card-max-width,640px);box-sizing:border-box;margin:auto}
.rssh-session-setup-hero{text-align:center;margin-bottom:20px}
.rssh-session-setup-hero h2{font-size:26px;line-height:32px;font-weight:500;margin:0}
.rssh-session-setup-hero .rssh-flow-muted{margin:4px 0 0;font-size:14px;line-height:22px}
.rssh-session-setup-workspace{display:flex;align-items:flex-start;gap:8px;min-width:0;max-width:100%;margin:0 0 12px;padding:0 8px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.rssh-session-setup-workspace > svg{flex:none;margin-top:1px;color:var(--dsw-alias-label-tertiary)}
.rssh-session-setup-workspace-path{flex:1;min-width:0;color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code, ui-monospace, monospace);font-size:12px;line-height:18px;white-space:normal;overflow-wrap:anywhere}
/* The app's own composer surface: radius, fill and elevation as DSH 0.3.0 InputBar draws them. */
.rssh-session-setup-panel{display:flex;flex-direction:column;gap:12px;padding:14px 16px 12px;border:0;border-radius:var(--dsw-radius-panel);background:var(--dsw-specific-input-major);--dsw-elevation-stroke-color:var(--dsw-alias-border-l2);box-shadow:var(--dsw-elevation-soft)}
.rssh-session-setup-chips{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;min-width:0}
.rssh-session-setup-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.rssh-session-setup-field-label{padding-left:10px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.rssh-session-setup-field .rssh-selector{box-sizing:border-box;width:100%;max-width:none;justify-content:flex-start;text-align:left}
.rssh-session-setup-field .rssh-selector > .rssh-selector-label{flex:1;text-align:left}
.rssh-session-setup-field .rssh-selector > svg:last-child{flex:none;margin-left:auto}
.rssh-session-setup-note{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere}
.rssh-session-setup-actions{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}
.rssh-session-setup-fixed{flex:1;min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
@media(max-width:560px){.rssh-session-setup{padding:20px 12px}.rssh-session-setup-chips{grid-template-columns:1fr}.rssh-session-setup-actions{flex-wrap:wrap}.rssh-session-setup-actions .rssh-native-button{margin-left:auto}}
`;

export function SessionSetup({ backend, onSelected }) {
  const t = useT();
  const [form, setForm] = React.useState({ type: '', permission: '', confirmBypass: false });
  const [status, setStatus] = React.useState({ busy: false, error: null });
  const [error, setError] = React.useState('');
  const [confirmation, setConfirmation] = React.useState(false), [acknowledged, setAcknowledged] = React.useState(false);
  const controller = React.useRef(null), latest = React.useRef(onSelected); latest.current = onSelected;
  React.useLayoutEffect(() => {
    const selection = createSessionSelection({ request: api, changed: setStatus, selected: result => latest.current(result) });
    controller.current = selection;
    return () => selection.dispose();
  }, [backend.sessionId]);
  const disabled = status.busy || backend.archived === true;
  const clearError = () => { setError(''); setStatus(current => ({ ...current, error: null })); };
  const change = (key, value) => {
    if (key === 'type') {
      setForm(current => ({ ...current, ...sessionFormForAgent(value) }));
      setConfirmation(false); setAcknowledged(false);
    } else setForm(current => ({ ...current, [key]: value, ...(key !== 'confirmBypass' ? { confirmBypass: false } : {}) }));
    clearError();
  };
  const choosePermission = value => {
    if (value === 'bypass' && !(form.permission === 'bypass' && form.confirmBypass)) {
      setAcknowledged(false); setConfirmation(true); return;
    }
    // Bypass, already confirmed and chosen again, is not a change: it stays
    // confirmed. Changing the permission drops a confirmation, and going
    // through that here left the seat reading "Bypass" with Start disabled
    // and nothing said.
    if (value === 'bypass') { clearError(); return; }
    change('permission', value);
  };
  const cancelConfirmation = () => { setConfirmation(false); setAcknowledged(false); };
  const confirmRisk = () => {
    setForm(current => ({ ...current, permission: 'bypass', confirmBypass: true }));
    cancelConfirmation(); clearError();
  };
  function submit(event) {
    event.preventDefault();
    if (disabled || confirmation) return;
    const payload = sessionBackendPayload(backend.sessionId, form);
    if (payload.error) { setError(t(payload.error === 'bypassConfirm' ? 'session.setup.riskAcknowledge' : 'session.setup.invalid', payload.error === 'bypassConfirm' ? { mode: t(permissionMessageKey(form.type, 'bypass')) } : {})); return; }
    clearError(); void controller.current?.submit(payload.value);
  }
  // Each Agent's row carries the Agent's own mark, as the session list shows it, and so does the trigger for the Agent chosen.
  const agents = ACP_AGENT_IDS.map(id => ({ id, label: ACP_AGENTS[id].label, icon: h(AgentMark, { agent: id }) }));
  const permissions = permissionValuesForAgent(form.type).map(value => ({ id: value, label: t(permissionMessageKey(form.type, value)) }));
  const invalidPermission = !!form.type && !permissions.some(option => option.id === form.permission);
  const permissionControl = invalidPermission
    ? h('div', { role: 'alert', className: 'rssh-flow-error' }, t('session.setup.invalid'))
    : h(Select, { label: t('rssh.flow.permission'), value: form.permission, options: permissions, disabled: disabled || permissionValuesForAgent(form.type).length < 2, align: 'start', className: 'rssh-session-setup-permission', icon: h(NativeIcon, { name: 'permission', size: 16 }), onChange: choosePermission });
  return h('section', { className: 'rssh-session-setup', 'aria-label': t('session.setup.title') },
    h('style', null, formCss + css),
    h('form', { className: 'rssh-flow rssh-session-setup-form', onSubmit: submit, 'aria-busy': status.busy },
      h('div', { className: 'rssh-session-setup-hero' },
        h('h2', null, t('session.setup.title')),
        h('p', { className: 'rssh-flow-muted' }, t('session.setup.description'))),
      h('div', { className: 'rssh-session-setup-workspace', title: backend.workspace.remotePath, 'aria-label': `${t('session.setup.workspace')}: ${backend.workspace.remotePath}` },
        h(NativeIcon, { name: 'folder', size: 16 }),
        h('span', { className: 'rssh-session-setup-workspace-path', dir: 'ltr' }, backend.workspace.remotePath)),
      h('div', { className: 'rssh-session-setup-panel' },
        h('div', { className: 'rssh-session-setup-chips' },
          h('div', { className: 'rssh-session-setup-field' },
            h('span', { className: 'rssh-session-setup-field-label' }, t('session.setup.agentField')),
            h(Select, { label: t('rssh.flow.backend'), value: form.type, options: agents, disabled, align: 'start',
              // The trigger carries the chosen Agent's own mark; before one is chosen, the app's own mark of an Agent, as before.
              icon: form.type ? h(AgentMark, { agent: form.type }) : h(NativeIcon, { name: 'agent-preset-outline', size: 16 }), onChange: value => change('type', value) })),
          h('div', { className: 'rssh-session-setup-field' },
            h('span', { className: 'rssh-session-setup-field-label' }, t('session.setup.permissionField')),
            permissionControl)),
        form.type === 'pi' ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t('session.setup.piPermission')) : null,
        permissionScopeKey(form.type) ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t(permissionScopeKey(form.type))) : null,
        backend.archived ? h('div', { role: 'status', className: 'rssh-flow-warning' }, t('session.setup.archived')) : null,
        error || status.error ? h('div', { role: 'alert', className: 'rssh-flow-error' }, error || formatError(status.error)) : null,
        h('div', { className: 'rssh-session-setup-actions' },
          h('span', { className: 'rssh-session-setup-fixed' }, t('session.setup.fixed')),
          h(ui.Button, { type: 'submit', variant: 'primary', loading: status.busy,
            disabled: disabled || !form.type || invalidPermission || form.permission === 'bypass' && !form.confirmBypass }, t('session.setup.start')))),
      h(ui.Modal, { open: confirmation, onClose: cancelConfirmation,
        title: t('session.setup.riskTitle', { mode: t(permissionMessageKey(form.type, 'bypass')) }),
        description: t('rssh.flow.bypassWarning'), closeLabel: t('rssh.flow.close'),
        footer: h(React.Fragment, null,
          h(ui.Button, { type: 'button', variant: 'ghost', disabled: status.busy, onClick: cancelConfirmation }, t('rssh.flow.cancel')),
          h(ui.Button, { type: 'button', variant: 'primary', disabled: !acknowledged || status.busy, onClick: confirmRisk }, t('session.setup.confirmRisk'))) },
        h(ui.Checkbox, { checked: acknowledged, disabled: status.busy, onChange: setAcknowledged,
          label: t('session.setup.riskAcknowledge', { mode: t(permissionMessageKey(form.type, 'bypass')) }) }))));
}
