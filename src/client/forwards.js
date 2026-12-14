// Port forwards of the person's own connections. Each is one ssh process on this machine;
// what is shown is what the host says about that process, and nothing is shown before it has said.
import React from 'react';
import { h, ui, api, useT, formatError, NativeIcon } from './shared.js';

export const messages = {
  zh: { 'fw.title': '端口转发', 'fw.description': '经 SSH 转发端口，只监听 127.0.0.1；DSH 重启后不会自动恢复。',
    'fw.local': '本机 → 远端', 'fw.reverse': '远端 → 本机', 'fw.profile': '连接', 'fw.direction': '方向', 'fw.add': '添加', 'fw.save': '保存',
    'fw.listenLocal': '本机监听端口', 'fw.listenReverse': '远端监听端口', 'fw.targetLocal': '目标（远端可达的服务）', 'fw.targetReverse': '目标（本机的服务）', 'fw.addTitle': '添加端口转发', 'fw.targetPlaceholder': '主机:端口，如 127.0.0.1:80', 'fw.targetInvalid': '目标要写成「主机:端口」，如 127.0.0.1:80。',
    'fw.start': '启动', 'fw.stop': '停止', 'fw.remove': '删除', 'fw.more': '更多操作：{name}', 'fw.running': '运行中', 'fw.stopped': '已停止', 'fw.exited': '已退出（代码 {code}）', 'fw.ended': '已结束', 'fw.none': '还没有端口转发',
    'fw.confirmTitle': '添加反向转发？', 'fw.confirmDescription': '反向转发会让远端主机在它的 127.0.0.1 上打开一个端口。共享主机上的其他进程可能借此访问本机的服务。',
    'fw.confirmCheck': '我确认在这台远端主机上开放这个端口', 'fw.failed': '端口转发操作没有完成', 'fw.listFailed': '端口转发列表没有读到', 'fw.invalid': '请填写 1 到 65535 之间的端口' },
  en: { 'fw.title': 'Port forwards', 'fw.description': 'Ports forwarded over SSH, listening on 127.0.0.1 only; they do not come back after DSH restarts.',
    'fw.local': 'This machine → remote', 'fw.reverse': 'Remote → this machine', 'fw.profile': 'Connection', 'fw.direction': 'Direction', 'fw.add': 'Add', 'fw.save': 'Save',
    'fw.listenLocal': 'Listen port here', 'fw.listenReverse': 'Listen port on the remote', 'fw.targetLocal': 'Target (a service the remote can reach)', 'fw.targetReverse': 'Target (a service of this machine)', 'fw.addTitle': 'Add a port forward', 'fw.targetPlaceholder': 'host:port, as 127.0.0.1:80', 'fw.targetInvalid': 'Write the target as host:port, as 127.0.0.1:80.',
    'fw.start': 'Start', 'fw.stop': 'Stop', 'fw.remove': 'Remove', 'fw.more': 'More actions: {name}', 'fw.running': 'Running', 'fw.stopped': 'Stopped', 'fw.exited': 'Exited (code {code})', 'fw.ended': 'Ended', 'fw.none': 'No port forwards yet',
    'fw.confirmTitle': 'Add a reverse forward?', 'fw.confirmDescription': 'A reverse forward has the remote host open a port on its 127.0.0.1. Other processes on a shared machine may reach a service of this machine through it.',
    'fw.confirmCheck': 'I confirm opening this port on the remote host', 'fw.failed': 'The port forward action did not finish', 'fw.listFailed': 'The list of port forwards could not be read', 'fw.invalid': 'Ports must be between 1 and 65535' },
};
/** The target as a person writes it: the port is what follows the last colon, so that `[::1]:80` reads as it should. */
export function parseTarget(text) {
  const value = String(text ?? '').trim(); const index = value.lastIndexOf(':');
  if (index <= 0 || index === value.length - 1) return null;
  const port = value.slice(index + 1);
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return null;
  const written = value.slice(0, index); const bracketed = written.startsWith('[') && written.endsWith(']');
  const host = bracketed ? written.slice(1, -1) : written;
  // A host has no colon of its own, unless it is an address of IPv6 in its brackets.
  return host && !/\s/.test(host) && (bracketed || !host.includes(':')) ? { host, port: Number(port) } : null;
}
export const css = `
.rssh-forwards-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);margin:8px 0 0;overflow-wrap:anywhere}
.rssh-forwards-state{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.rssh-forwards-dialog-form{display:flex;flex-direction:column;gap:14px}
.rssh-forwards-field{display:flex;flex-direction:column;gap:6px;min-width:0}.rssh-forwards-field > span{font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary)}
.rssh-forwards-field input,.rssh-forwards-field select{width:100%;min-width:0}
.rssh-forwards-confirm{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px}
.rssh-forwards-warning{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
`;

const isPort = value => /^\d{1,5}$/.test(String(value)) && Number(value) >= 1 && Number(value) <= 65535;

// The row's other action, behind the page's own "more" mark, as the rows beside it keep theirs.
function ForwardMore({ name, disabled, onRemove }) {
  const t = useT(); const [open, setOpen] = React.useState(false);
  const label = t('fw.more', { name });
  return h(ui.Menu, { open, onClose: () => setOpen(false), align: 'end', 'aria-label': label, items: [{ id: 'remove', label: t('fw.remove'), danger: true }],
    onSelect: id => { setOpen(false); if (id === 'remove') onRemove(); },
    anchor: h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-settings-icon-button', disabled, title: label, 'aria-label': label, onClick: () => setOpen(value => !value) }, h(NativeIcon, { name: 'more', size: 14 })) });
}

export function ForwardsPanel(props) {
  const t = useT();
  const profiles = props.profiles || [];
  const [report, setReport] = React.useState(null);
  const [busy, setBusy] = React.useState('');
  const [failure, setFailure] = React.useState('');
  const [form, setForm] = React.useState(null);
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
  // The form is a dialog: it is open while `form` holds what has been filled in, and closed when that is null.
  const openForm = () => { setFailure(''); setForm({ profileId: profiles[0].id, direction: 'local', listenPort: '', target: '', confirmed: false }); };
  const closeForm = () => { setForm(null); setFailure(''); };
  async function save() {
    const target = parseTarget(form.target);
    if (!isPort(form.listenPort)) { setFailure(t('fw.invalid')); return; }
    if (!target) { setFailure(t('fw.targetInvalid')); return; }
    // `confirm: true` is what the Host asks for before it saves a reverse forward. It is sent from the dialog, and only once its box is ticked.
    const result = await act('setForward', { profileId: form.profileId, direction: form.direction, listenPort: Number(form.listenPort), targetHost: target.host, targetPort: target.port,
      ...(form.direction === 'reverse' ? { confirm: true } : {}) });
    // A forward that is saved is in the list; the dialog closes, so that the same one is not saved twice.
    if (result.ok) closeForm();
  }
  const forwards = report && !report.failed ? report.forwards : [];
  const address = forward => `127.0.0.1:${forward.listenPort} → ${forward.targetHost}:${forward.targetPort}`;
  const stateOf = forward => forward.state === 'running' ? h('span', { className: 'rssh-forwards-state', role: 'status' }, h(ui.StateDot, { state: 'ongoing' }), t('fw.running'))
    : forward.state === 'exited' ? h('span', { className: 'rssh-forwards-state', role: 'status' }, h(ui.StateDot, { state: 'done' }), forward.exitCode === undefined ? t('fw.ended') : t('fw.exited', { code: forward.exitCode }))
    : h('span', { className: 'rssh-forwards-state' }, t('fw.stopped'));
  // The dialog's words follow the direction chosen: the port to listen on is named by where it listens, the target by where it is.
  const reverse = form?.direction === 'reverse';
  const locked = busy === 'new';
  const field = (label, control) => h('label', { className: 'rssh-forwards-field' }, h('span', null, label), control);
  return h('section', { className: 'rssh-settings-group', 'aria-label': t('fw.title') },
    // The page's own header: the title and one line at the left, the one action of the group at the right.
    h('div', { className: 'rssh-settings-header' },
      h('div', { className: 'rssh-settings-heading' }, h('h2', null, t('fw.title')), h('p', { className: 'rssh-settings-description' }, t('fw.description'))),
      profiles.length === 0 || form !== null ? null : h(ui.Button, { size: 'sm', onClick: openForm }, t('fw.add'))),
    // While the dialog is open, what went wrong is said inside it.
    failure && form === null ? h('p', { className: 'rssh-forwards-error', role: 'alert' }, failure) : null,
    report?.warning ? h('p', { className: 'rssh-forwards-error', role: 'status' }, report.warning) : null,
    // A list that could not be read is said, with why — it is not shown as a list without forwards.
    report?.failed ? h('p', { className: 'rssh-forwards-error', role: 'alert' }, t('fw.listFailed') + (report.failed ? ' — ' + report.failed : '')) : null,
    report && !report.failed && forwards.length === 0 && form === null ? h('p', { className: 'rssh-settings-muted rssh-settings-empty' }, t('fw.none')) : null,
    forwards.length ? h('div', { className: 'rssh-settings-list' }, forwards.map(forward => h('div', { key: forward.id, className: 'rssh-settings-row' },
      h('div', { className: 'rssh-settings-info' },
        h('div', { className: 'rssh-settings-row-title rssh-settings-path' }, address(forward)),
        h('div', { className: 'rssh-settings-meta' },
          h('span', { className: 'rssh-settings-muted' }, profiles.find(profile => profile.id === forward.profileId)?.name || forward.profileId),
          h(ui.Tag, { tone: 'neutral' }, t(forward.direction === 'reverse' ? 'fw.reverse' : 'fw.local')),
          stateOf(forward)),
        forward.error ? h('div', { className: 'rssh-settings-row-result', title: forward.error }, forward.error) : null),
      // One action is in sight: the forward's own. Removing it sits behind the page's "more" mark.
      h('div', { className: 'rssh-settings-actions' },
        forward.state === 'running'
          ? h(ui.Button, { size: 'sm', variant: 'ghost', disabled: busy === forward.id, loading: busy === forward.id, onClick: () => act('stopForward', { id: forward.id }) }, t('fw.stop'))
          : h(ui.Button, { size: 'sm', variant: 'ghost', disabled: busy === forward.id, loading: busy === forward.id, onClick: () => act('startForward', { id: forward.id }) }, t('fw.start')),
        forward.state === 'running' ? null : h(ForwardMore, { name: address(forward), disabled: busy === forward.id, onRemove: () => act('removeForward', { id: forward.id }) }))))) : null,
    // Adding a forward is a dialog, as adding a workspace is: the page's column is too narrow for five fields, and a dialog has room for each to be named.
    form ? h(ui.Modal, { open: true, className: 'rssh-settings-dialog rssh-forwards-dialog', title: t('fw.addTitle'), closeLabel: t('rssh.settings.close'), onClose: closeForm,
      footer: h(React.Fragment, null,
        h(ui.Button, { disabled: locked, onClick: closeForm }, t('rssh.settings.cancel')),
        h(ui.Button, { variant: 'primary', loading: locked, disabled: locked || (reverse && !form.confirmed), onClick: () => void save() }, t('fw.save'))) },
      failure ? h('p', { className: 'rssh-forwards-error', role: 'alert' }, failure) : null,
      h('form', { className: 'rssh-forwards-dialog-form', onSubmit: event => { event.preventDefault(); void save(); } },
        field(t('fw.profile'), h(ui.SelectField, { value: form.profileId, disabled: locked, 'aria-label': t('fw.profile'), onChange: event => change('profileId', event.target.value) },
          profiles.map(profile => h('option', { key: profile.id, value: profile.id }, profile.name)))),
        field(t('fw.direction'), h(ui.SelectField, { value: form.direction, disabled: locked, 'aria-label': t('fw.direction'), onChange: event => change('direction', event.target.value) },
          h('option', { value: 'local' }, t('fw.local')), h('option', { value: 'reverse' }, t('fw.reverse')))),
        field(t(reverse ? 'fw.listenReverse' : 'fw.listenLocal'), h(ui.Input, { type: 'number', min: 1, max: 65535, value: form.listenPort, disabled: locked,
          'aria-label': t(reverse ? 'fw.listenReverse' : 'fw.listenLocal'), onChange: event => change('listenPort', event.target.value) })),
        field(t(reverse ? 'fw.targetReverse' : 'fw.targetLocal'), h(ui.Input, { value: form.target, disabled: locked, placeholder: t('fw.targetPlaceholder'),
          'aria-label': t(reverse ? 'fw.targetReverse' : 'fw.targetLocal'), spellCheck: false, onChange: event => change('target', event.target.value) })),
        // A reverse forward opens a port on the remote host: it is saved only after an explicit confirmation, asked for here.
        reverse ? h('div', { className: 'rssh-forwards-confirm', role: 'group', 'aria-label': t('fw.confirmTitle') },
          h('p', { className: 'rssh-forwards-warning' }, t('fw.confirmDescription')),
          h(ui.Checkbox, { checked: form.confirmed, disabled: locked, label: t('fw.confirmCheck'), onChange: checked => change('confirmed', checked) })) : null)) : null);
}
