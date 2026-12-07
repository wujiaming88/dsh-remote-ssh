// Port forwards of the person's own connections. Each is one ssh process on this machine;
// what is shown is what the host says about that process, and nothing is shown before it has said.
import React from 'react';
import { h, ui, api, useT, formatError, Select } from './shared.js';

export const messages = {
  zh: { 'fw.title': '端口转发', 'fw.description': '本机转发在本机的 127.0.0.1 上监听，经 SSH 连到远端主机可达的服务；反向转发让远端主机在它的 127.0.0.1 上监听，连接回本机。转发不会随 DSH 重启而自动恢复。',
    'fw.local': '本机 → 远端', 'fw.reverse': '远端 → 本机', 'fw.profile': '连接', 'fw.direction': '方向', 'fw.listen': '监听端口', 'fw.targetHost': '目标主机', 'fw.targetPort': '目标端口', 'fw.add': '添加',
    'fw.start': '启动', 'fw.stop': '停止', 'fw.remove': '删除', 'fw.running': '运行中', 'fw.stopped': '已停止', 'fw.exited': '已退出（代码 {code}）', 'fw.ended': '已结束', 'fw.none': '还没有端口转发',
    'fw.confirmTitle': '添加反向转发？', 'fw.confirmDescription': '反向转发会让远端主机在它的 127.0.0.1 上打开一个端口。共享主机上的其他进程可能借此访问本机的服务。',
    'fw.confirmCheck': '我确认在这台远端主机上开放这个端口', 'fw.confirm': '确认添加', 'fw.failed': '端口转发操作没有完成', 'fw.invalid': '请填写 1 到 65535 之间的端口', 'fw.targetHint': '本机转发的目标在远端主机上解析，反向转发的目标在本机解析' },
  en: { 'fw.title': 'Port forwards', 'fw.description': 'A local forward listens on 127.0.0.1 of this machine and reaches, over SSH, a service the remote host can reach; a reverse forward has the remote host listen on its 127.0.0.1 and connect back to this machine. Forwards do not come back on their own after DSH restarts.',
    'fw.local': 'This machine → remote', 'fw.reverse': 'Remote → this machine', 'fw.profile': 'Connection', 'fw.direction': 'Direction', 'fw.listen': 'Listen port', 'fw.targetHost': 'Target host', 'fw.targetPort': 'Target port', 'fw.add': 'Add',
    'fw.start': 'Start', 'fw.stop': 'Stop', 'fw.remove': 'Remove', 'fw.running': 'Running', 'fw.stopped': 'Stopped', 'fw.exited': 'Exited (code {code})', 'fw.ended': 'Ended', 'fw.none': 'No port forwards yet',
    'fw.confirmTitle': 'Add a reverse forward?', 'fw.confirmDescription': 'A reverse forward has the remote host open a port on its 127.0.0.1. Other processes on a shared machine may reach a service of this machine through it.',
    'fw.confirmCheck': 'I confirm opening this port on the remote host', 'fw.confirm': 'Confirm', 'fw.failed': 'The port forward action did not finish', 'fw.invalid': 'Ports must be between 1 and 65535', 'fw.targetHint': 'The target of a local forward is resolved on the remote host; of a reverse forward, on this machine' },
};
export const css = `
.rssh-forwards-list{display:flex;flex-direction:column;gap:6px}
.rssh-forwards-state{display:inline-flex;align-items:center;gap:6px;font-size:12px}
.rssh-forwards-error{font-size:12px;color:var(--dsh-color-danger,var(--dsh-danger,#c0392b));margin:0}
.rssh-forwards-form{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding-top:8px;border-top:1px solid var(--dsh-border-color,rgba(127,127,127,.25))}
.rssh-forwards-pending{display:flex;flex-direction:column;gap:10px}
`;

const isPort = value => /^\d{1,5}$/.test(String(value)) && Number(value) >= 1 && Number(value) <= 65535;

export function ForwardsPanel(props) {
  const t = useT();
  const profiles = props.profiles || [];
  const [report, setReport] = React.useState(null);
  const [busy, setBusy] = React.useState('');
  const [failure, setFailure] = React.useState('');
  const [form, setForm] = React.useState(null);
  const [confirming, setConfirming] = React.useState(null);
  const generation = React.useRef(0);
  async function refresh() {
    const current = ++generation.current;
    const result = await api('listForwards', {});
    if (current !== generation.current) return;
    setReport(result.ok ? result : { failed: formatError(result) });
  }
  // A forward's state is its process; the list is asked again now and then while the panel is shown.
  React.useEffect(() => { void refresh(); const timer = setInterval(() => { void refresh(); }, 3000); return () => { generation.current++; clearInterval(timer); }; }, []);
  async function act(method, args) {
    setBusy(args.id || 'new');
    const result = await api(method, args);
    setBusy('');
    setFailure(result.ok ? '' : formatError(result));
    if (result.ok) await refresh();
    return result;
  }
  const change = (key, value) => setForm(current => ({ ...current, [key]: value }));
  function submit(event) {
    event.preventDefault();
    if (!isPort(form.listenPort) || !isPort(form.targetPort)) { setFailure(t('fw.invalid')); return; }
    // A reverse forward opens a port on the remote host: it is added only after an explicit confirmation.
    if (form.direction === 'reverse') setConfirming(form);
    else void act('setForward', { profileId: form.profileId, direction: form.direction, listenPort: Number(form.listenPort), targetHost: form.targetHost || '127.0.0.1', targetPort: Number(form.targetPort) });
  }
  const forwards = report && !report.failed ? report.forwards : [];
  const stateOf = forward => forward.state === 'running' ? h('span', { className: 'rssh-forwards-state', role: 'status' }, h(ui.StateDot, { state: 'ongoing' }), t('fw.running'))
    : forward.state === 'exited' ? h('span', { className: 'rssh-forwards-state', role: 'status' }, h(ui.StateDot, { state: 'done' }), forward.exitCode === undefined ? t('fw.ended') : t('fw.exited', { code: forward.exitCode }))
    : h('span', { className: 'rssh-forwards-state' }, t('fw.stopped'));
  return h('div', { className: 'rssh-forwards-list' },
    failure ? h('p', { className: 'rssh-forwards-error', role: 'alert' }, failure) : null,
    report?.warning ? h('p', { className: 'rssh-forwards-error', role: 'status' }, report.warning) : null,
    report && !report.failed && forwards.length === 0 ? h('p', { className: 'rssh-settings-muted' }, t('fw.none')) : null,
    forwards.map(forward => h('div', { key: forward.id, className: 'rssh-settings-row' },
      h('div', { className: 'rssh-settings-info' },
        h('div', { className: 'rssh-settings-row-title rssh-settings-path' }, t(forward.direction === 'reverse' ? 'fw.reverse' : 'fw.local'), '  127.0.0.1:', forward.listenPort, ' → ', forward.targetHost, ':', forward.targetPort),
        h('div', { className: 'rssh-settings-meta' },
          h('span', { className: 'rssh-settings-muted' }, profiles.find(profile => profile.id === forward.profileId)?.name || forward.profileId),
          stateOf(forward),
          forward.error ? h('span', { className: 'rssh-settings-muted', title: forward.error }, forward.error) : null)),
      h('div', { className: 'rssh-settings-actions' },
        forward.state === 'running'
          ? h(ui.Button, { size: 'sm', variant: 'ghost', disabled: busy === forward.id, loading: busy === forward.id, onClick: () => act('stopForward', { id: forward.id }) }, t('fw.stop'))
          : h(ui.Button, { size: 'sm', variant: 'ghost', disabled: busy === forward.id, loading: busy === forward.id, onClick: () => act('startForward', { id: forward.id }) }, t('fw.start')),
        forward.state === 'running' ? null : h(ui.Button, { size: 'sm', variant: 'ghost', disabled: busy === forward.id, onClick: () => act('removeForward', { id: forward.id }) }, t('fw.remove'))))),
    profiles.length === 0 ? null : form === null
      ? h('div', { className: 'rssh-settings-actions rssh-settings-toolbar' }, h(ui.Button, { size: 'sm', variant: 'ghost', onClick: () => { setFailure(''); setForm({ profileId: profiles[0].id, direction: 'local', listenPort: '', targetHost: '127.0.0.1', targetPort: '' }); } }, t('fw.add')))
      : h('form', { className: 'rssh-forwards-form', onSubmit: submit },
        h(Select, { label: t('fw.profile'), value: form.profileId, options: profiles.map(profile => ({ id: profile.id, label: profile.name })), onChange: value => change('profileId', value) }),
        h(Select, { label: t('fw.direction'), value: form.direction, options: [{ id: 'local', label: t('fw.local') }, { id: 'reverse', label: t('fw.reverse') }], onChange: value => change('direction', value) }),
        h(ui.Input, { type: 'number', min: 1, max: 65535, value: form.listenPort, placeholder: t('fw.listen'), 'aria-label': t('fw.listen'), onChange: event => change('listenPort', event.target.value) }),
        h(ui.Input, { type: 'number', min: 1, max: 65535, value: form.targetPort, placeholder: t('fw.targetPort'), 'aria-label': t('fw.targetPort'), onChange: event => change('targetPort', event.target.value) }),
        h(ui.Input, { value: form.targetHost, placeholder: t('fw.targetHost'), 'aria-label': t('fw.targetHost'), onChange: event => change('targetHost', event.target.value) }),
        h(ui.Button, { type: 'submit', size: 'sm', variant: 'primary', disabled: busy === 'new', loading: busy === 'new' }, t('fw.add')),
        h(ui.Button, { size: 'sm', variant: 'ghost', disabled: busy === 'new', onClick: () => setForm(null) }, t('rssh.settings.cancel'))),
    form ? h('p', { className: 'rssh-settings-muted' }, t('fw.targetHint')) : null,
    confirming ? h(ui.Modal, { open: true, className: 'rssh-settings-dialog', title: t('fw.confirmTitle'), description: t('fw.confirmDescription'), closeLabel: t('rssh.settings.close'),
      onClose: () => setConfirming(null),
      footer: h(React.Fragment, null,
        h(ui.Button, { variant: 'ghost', onClick: () => setConfirming(null) }, t('rssh.settings.cancel')),
        h(ui.Button, { variant: 'primary', disabled: !confirming.confirmed, loading: busy === 'new', onClick: async () => {
          // `confirm: true` is what the Host asks for before it saves a reverse forward; it is sent from here, and only once the box is ticked.
          const result = await act('setForward', { profileId: confirming.profileId, direction: 'reverse', listenPort: Number(confirming.listenPort), targetHost: confirming.targetHost || '127.0.0.1', targetPort: Number(confirming.targetPort), confirm: true });
          if (result.ok) { setConfirming(null); setForm(null); }
        } }, t('fw.confirm'))) },
      h(ui.Checkbox, { checked: !!confirming.confirmed, label: t('fw.confirmCheck'), onChange: checked => setConfirming({ ...confirming, confirmed: checked }) })) : null);
}
