// Port forwards of the person's own connections. Each is one ssh process on this machine;
// what is shown is what the host says about that process, and nothing is shown before it has said.
import React from 'react';
import { h, ui, api, useT, formatError, NativeIcon } from './shared.js';

export const messages = {
  zh: { 'fw.title': '端口转发', 'fw.description': '经 SSH 转发端口，只监听 127.0.0.1；DSH 重启后不会自动恢复。',
    'fw.local': '本机 → 远端', 'fw.reverse': '远端 → 本机', 'fw.profile': '连接', 'fw.direction': '方向', 'fw.add': '添加', 'fw.save': '保存',
    'fw.listenLocal': '本机监听端口', 'fw.listenReverse': '远端监听端口', 'fw.target': '目标', 'fw.targetPlaceholder': '目标，如 127.0.0.1:80', 'fw.targetInvalid': '目标要写成「主机:端口」，如 127.0.0.1:80。',
    'fw.start': '启动', 'fw.stop': '停止', 'fw.remove': '删除', 'fw.more': '更多操作：{name}', 'fw.running': '运行中', 'fw.stopped': '已停止', 'fw.exited': '已退出（代码 {code}）', 'fw.ended': '已结束', 'fw.none': '还没有端口转发',
    'fw.confirmTitle': '添加反向转发？', 'fw.confirmDescription': '反向转发会让远端主机在它的 127.0.0.1 上打开一个端口。共享主机上的其他进程可能借此访问本机的服务。',
    'fw.confirmCheck': '我确认在这台远端主机上开放这个端口', 'fw.confirm': '确认添加', 'fw.failed': '端口转发操作没有完成', 'fw.invalid': '请填写 1 到 65535 之间的端口' },
  en: { 'fw.title': 'Port forwards', 'fw.description': 'Ports forwarded over SSH, listening on 127.0.0.1 only; they do not come back after DSH restarts.',
    'fw.local': 'This machine → remote', 'fw.reverse': 'Remote → this machine', 'fw.profile': 'Connection', 'fw.direction': 'Direction', 'fw.add': 'Add', 'fw.save': 'Save',
    'fw.listenLocal': 'Listen port here', 'fw.listenReverse': 'Listen port on the remote', 'fw.target': 'Target', 'fw.targetPlaceholder': 'Target, as 127.0.0.1:80', 'fw.targetInvalid': 'Write the target as host:port, as 127.0.0.1:80.',
    'fw.start': 'Start', 'fw.stop': 'Stop', 'fw.remove': 'Remove', 'fw.more': 'More actions: {name}', 'fw.running': 'Running', 'fw.stopped': 'Stopped', 'fw.exited': 'Exited (code {code})', 'fw.ended': 'Ended', 'fw.none': 'No port forwards yet',
    'fw.confirmTitle': 'Add a reverse forward?', 'fw.confirmDescription': 'A reverse forward has the remote host open a port on its 127.0.0.1. Other processes on a shared machine may reach a service of this machine through it.',
    'fw.confirmCheck': 'I confirm opening this port on the remote host', 'fw.confirm': 'Confirm', 'fw.failed': 'The port forward action did not finish', 'fw.invalid': 'Ports must be between 1 and 65535' },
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
.rssh-forwards-form{display:flex;flex-wrap:nowrap;align-items:center;gap:4px;margin-top:4px;padding:14px 0 4px;border-top:.5px solid var(--dsw-alias-border-l2)}
.rssh-forwards-form > *{min-width:0}.rssh-forwards-form input,.rssh-forwards-form select{width:100%;min-width:0}
.rssh-forwards-profile{flex:0 1 128px;width:128px;min-width:100px}.rssh-forwards-direction{flex:0 1 124px;width:124px;min-width:112px}
.rssh-forwards-port{flex:0 0 84px;width:84px}.rssh-forwards-target{flex:1 1 150px;width:150px}
.rssh-forwards-form > .rssh-native-button{flex:0 0 auto}
`;

const isPort = value => /^\d{1,5}$/.test(String(value)) && Number(value) >= 1 && Number(value) <= 65535;

// The row's other action, behind the page's own "more" mark, as the rows beside it keep theirs.
function ForwardMore({ name, disabled, onRemove }) {
  const t = useT(); const [open, setOpen] = React.useState(false);
  const label = t('fw.more', { name });
  return h(ui.Menu, { open, onClose: () => setOpen(false), align: 'end', 'aria-label': label, items: [{ id: 'remove', label: t('fw.remove') }],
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
  const openForm = () => { setFailure(''); setForm({ profileId: profiles[0].id, direction: 'local', listenPort: '', target: '127.0.0.1:' }); };
  const closeForm = () => { setForm(null); setFailure(''); };
  async function save(forward) {
    const result = await act('setForward', { profileId: forward.profileId, direction: forward.direction, listenPort: Number(forward.listenPort), targetHost: forward.targetHost || '127.0.0.1', targetPort: Number(forward.targetPort) });
    // A forward that is saved is in the list; the form closes, so that the same one is not saved twice.
    if (result.ok) closeForm();
    return result;
  }
  function submit(event) {
    event.preventDefault();
    const target = parseTarget(form.target);
    if (!isPort(form.listenPort)) { setFailure(t('fw.invalid')); return; }
    if (!target) { setFailure(t('fw.targetInvalid')); return; }
    const forward = { profileId: form.profileId, direction: form.direction, listenPort: form.listenPort, targetHost: target.host, targetPort: target.port };
    // A reverse forward opens a port on the remote host: it is added only after an explicit confirmation.
    if (forward.direction === 'reverse') setConfirming(forward);
    else void save(forward);
  }
  const forwards = report && !report.failed ? report.forwards : [];
  const address = forward => `127.0.0.1:${forward.listenPort} → ${forward.targetHost}:${forward.targetPort}`;
  const stateOf = forward => forward.state === 'running' ? h('span', { className: 'rssh-forwards-state', role: 'status' }, h(ui.StateDot, { state: 'ongoing' }), t('fw.running'))
    : forward.state === 'exited' ? h('span', { className: 'rssh-forwards-state', role: 'status' }, h(ui.StateDot, { state: 'done' }), forward.exitCode === undefined ? t('fw.ended') : t('fw.exited', { code: forward.exitCode }))
    : h('span', { className: 'rssh-forwards-state' }, t('fw.stopped'));
  // The form's words follow the direction chosen: the port to listen on is named by where it listens.
  const reverse = form?.direction === 'reverse';
  const locked = busy === 'new';
  return h('section', { className: 'rssh-settings-group', 'aria-label': t('fw.title') },
    // The page's own header: the title and one line at the left, the one action of the group at the right.
    h('div', { className: 'rssh-settings-header' },
      h('div', { className: 'rssh-settings-heading' }, h('h2', null, t('fw.title')), h('p', { className: 'rssh-settings-description' }, t('fw.description'))),
      profiles.length === 0 || form !== null ? null : h(ui.Button, { size: 'sm', onClick: openForm }, t('fw.add'))),
    failure ? h('p', { className: 'rssh-forwards-error', role: 'alert' }, failure) : null,
    report?.warning ? h('p', { className: 'rssh-forwards-error', role: 'status' }, report.warning) : null,
    report && !report.failed && forwards.length === 0 && form === null ? h('p', { className: 'rssh-settings-muted rssh-settings-empty' }, t('fw.none')) : null,
    forwards.length ? h('div', { className: 'rssh-settings-list' }, forwards.map(forward => h('div', { key: forward.id, className: 'rssh-settings-row' },
      h('div', { className: 'rssh-settings-info' },
        h('div', { className: 'rssh-settings-row-title rssh-settings-path' }, address(forward)),
        h('div', { className: 'rssh-settings-meta' },
          h('span', { className: 'rssh-settings-muted' }, profiles.find(profile => profile.id === forward.profileId)?.name || forward.profileId),
          h(ui.Tag, null, t(forward.direction === 'reverse' ? 'fw.reverse' : 'fw.local')),
          stateOf(forward)),
        forward.error ? h('div', { className: 'rssh-settings-row-result', title: forward.error }, forward.error) : null),
      // One action is in sight: the forward's own. Removing it sits behind the page's "more" mark.
      h('div', { className: 'rssh-settings-actions' },
        forward.state === 'running'
          ? h(ui.Button, { size: 'sm', variant: 'ghost', disabled: busy === forward.id, loading: busy === forward.id, onClick: () => act('stopForward', { id: forward.id }) }, t('fw.stop'))
          : h(ui.Button, { size: 'sm', variant: 'ghost', disabled: busy === forward.id, loading: busy === forward.id, onClick: () => act('startForward', { id: forward.id }) }, t('fw.start')),
        forward.state === 'running' ? null : h(ForwardMore, { name: address(forward), disabled: busy === forward.id, onRemove: () => act('removeForward', { id: forward.id }) }))))) : null,
    // One row, in the app's own controls. The page's column is narrow — about 535 px, from where the group's one action ends — so the target is
    // one field, and what a field is for is said in its own hint and to assistive software, not in a line above it.
    form ? h('form', { className: 'rssh-forwards-form', onSubmit: submit },
      h(ui.SelectField, { className: 'rssh-forwards-profile', value: form.profileId, disabled: locked, 'aria-label': t('fw.profile'), onChange: event => change('profileId', event.target.value) },
        profiles.map(profile => h('option', { key: profile.id, value: profile.id }, profile.name))),
      h(ui.SelectField, { className: 'rssh-forwards-direction', value: form.direction, disabled: locked, 'aria-label': t('fw.direction'), onChange: event => change('direction', event.target.value) },
        h('option', { value: 'local' }, t('fw.local')), h('option', { value: 'reverse' }, t('fw.reverse'))),
      h(ui.Input, { type: 'number', min: 1, max: 65535, className: 'rssh-forwards-port', value: form.listenPort, disabled: locked, placeholder: t(reverse ? 'fw.listenReverse' : 'fw.listenLocal'),
        'aria-label': t(reverse ? 'fw.listenReverse' : 'fw.listenLocal'), onChange: event => change('listenPort', event.target.value) }),
      h(ui.Input, { className: 'rssh-forwards-target', value: form.target, disabled: locked, placeholder: t('fw.targetPlaceholder'), 'aria-label': t('fw.target'), spellCheck: false,
        onChange: event => change('target', event.target.value) }),
      h(ui.Button, { type: 'submit', size: 'sm', variant: 'primary', disabled: locked, loading: locked }, t('fw.save')),
      h(ui.Button, { size: 'sm', disabled: locked, onClick: closeForm }, t('rssh.settings.cancel'))) : null,
    confirming ? h(ui.Modal, { open: true, className: 'rssh-settings-dialog', title: t('fw.confirmTitle'), description: t('fw.confirmDescription'), closeLabel: t('rssh.settings.close'),
      onClose: () => setConfirming(null),
      footer: h(React.Fragment, null,
        h(ui.Button, { variant: 'ghost', onClick: () => setConfirming(null) }, t('rssh.settings.cancel')),
        h(ui.Button, { variant: 'primary', disabled: !confirming.confirmed, loading: busy === 'new', onClick: async () => {
          // `confirm: true` is what the Host asks for before it saves a reverse forward; it is sent from here, and only once the box is ticked.
          const result = await act('setForward', { profileId: confirming.profileId, direction: 'reverse', listenPort: Number(confirming.listenPort), targetHost: confirming.targetHost || '127.0.0.1', targetPort: Number(confirming.targetPort), confirm: true });
          if (result.ok) { setConfirming(null); closeForm(); }
        } }, t('fw.confirm'))) },
      h(ui.Checkbox, { checked: !!confirming.confirmed, label: t('fw.confirmCheck'), onChange: checked => setConfirming({ ...confirming, confirmed: checked }) })) : null);
}
