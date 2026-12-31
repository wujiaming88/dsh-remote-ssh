import React from 'react';
import {h, NativeIcon} from './shared.js';
import {transportFailureKind, transportErrorDetails} from './transport-error.js';

/** A transport failure is a short, readable notice; the raw SSH/adapter log is collapsed. */
export function AcpTransportError({item, t}) {
  const kind = transportFailureKind(item?.text);
  if (!kind) return null;
  const raw = transportErrorDetails(item.text);
  const titleKey = kind === 'connection' ? 'flow.connectionLostTitle' : 'flow.adapterFailedTitle';
  const detailKey = kind === 'connection' ? 'flow.connectionLostDetail' : 'flow.adapterFailedDetail';
  return h('div', {className: 'rssh-transport-error', role: 'alert'},
    h('span', {className: 'rssh-transport-error-icon', 'aria-hidden': true}, h(NativeIcon, {name: 'warning', size: 16})),
    h('div', {className: 'rssh-transport-error-body'},
      h('p', {className: 'rssh-transport-error-title'}, t(titleKey)),
      h('p', {className: 'rssh-transport-error-detail'}, t(detailKey)),
      raw ? h('details', {className: 'rssh-transport-error-more'},
        h('summary', null, t('flow.viewDetails')),
        h('pre', {className: 'rssh-transport-error-raw'}, raw)) : null));
}
