// Formats the ACP v2 providers/auth/quota snapshot into words a person can read.
// The Agent reports the data; a missing section is shown as missing, never inferred.
export const agentStatusMessages = {
  zh: {
    'agentStatus.failed': '读取登录与配额信息失败',
    'agentStatus.unsupported': '该 Agent 不提供登录、模型服务或配额信息。',
    'agentStatus.unsupportedV1': '该 Agent 使用 ACP v1，不提供登录、模型服务或配额信息。',
    'agentStatus.auth': '认证状态',
    'agentStatus.authenticated': '已认证',
    'agentStatus.unauthenticated': '未认证',
    'agentStatus.not_required': '无需认证',
    'agentStatus.unknown': '未知',
    'agentStatus.account': '当前账户',
    'agentStatus.authExpired': 'Agent 认证未完成或已过期，请先重新登录该 Agent。',
    'agentStatus.colon': '：',
    'agentStatus.listSeparator': '；',
    'agentStatus.providers': '模型服务',
    'agentStatus.noProviders': '未报告模型服务信息。',
    'agentStatus.quota': '配额',
    'agentStatus.noQuota': 'Agent 未上报配额数据（不代表没有额度）。',
    'agentStatus.partial': '部分信息不可用：{keys}',
    'agentStatus.pool.available': '可用',
    'agentStatus.pool.exhausted': '已用尽',
    'agentStatus.pool.unavailable': '不可用',
    'agentStatus.meterPercent': '已用 {percent}%',
    'agentStatus.meterAmount': '已用 {used}/{limit}{unit}，剩余 {remaining}',
    'agentStatus.meterUsed': '已用 {used}{unit}',
    'agentStatus.meterRemaining': '剩余 {remaining}{unit}',
  },
  en: {
    'agentStatus.failed': 'Could not read sign-in and quota information',
    'agentStatus.unsupported': 'This Agent does not provide sign-in, model-provider or quota information.',
    'agentStatus.unsupportedV1': 'This Agent uses ACP v1 and does not provide sign-in, model-provider or quota information.',
    'agentStatus.auth': 'Sign-in',
    'agentStatus.authenticated': 'Authenticated',
    'agentStatus.unauthenticated': 'Not authenticated',
    'agentStatus.not_required': 'No sign-in required',
    'agentStatus.unknown': 'Unknown',
    'agentStatus.account': 'Current account',
    'agentStatus.authExpired': 'The Agent is not authenticated or its credentials have expired. Sign in to the Agent first.',
    'agentStatus.colon': ': ',
    'agentStatus.listSeparator': '; ',
    'agentStatus.providers': 'Model provider',
    'agentStatus.noProviders': 'No model-provider information was reported.',
    'agentStatus.quota': 'Quota',
    'agentStatus.noQuota': 'The Agent did not report quota data (this does not mean there is no quota).',
    'agentStatus.partial': 'Some information unavailable: {keys}',
    'agentStatus.pool.available': 'available',
    'agentStatus.pool.exhausted': 'exhausted',
    'agentStatus.pool.unavailable': 'unavailable',
    'agentStatus.meterPercent': '{percent}% used',
    'agentStatus.meterAmount': '{used}/{limit}{unit} used, {remaining} remaining',
    'agentStatus.meterUsed': '{used}{unit} used',
    'agentStatus.meterRemaining': '{remaining}{unit} remaining',
  },
};

function errorText(result) {
  if (typeof result?.error === 'string' && result.error) return result.error;
  if (typeof result?.error?.message === 'string' && result.error.message) return result.error.message;
  return typeof result?.message === 'string' ? result.message : '';
}

export function agentStatusSummary(result, t) {
  if (!result?.ok) { const detail = errorText(result); return { rows: [], warnings: [t('agentStatus.failed') + (detail ? ': ' + detail : '')] }; }
  if (result.supported === false) return { rows: [], warnings: [t(result.reason === 'acp_v1' ? 'agentStatus.unsupportedV1' : 'agentStatus.unsupported')] };
  const rows = [], warnings = [];
  if (result.auth) {
    const state = String(result.auth.state || '');
    const stateKey = { authenticated: 'agentStatus.authenticated', unauthenticated: 'agentStatus.unauthenticated', not_required: 'agentStatus.not_required' }[state];
    const accounts = Array.isArray(result.auth.accounts) ? result.auth.accounts : [];
    const active = accounts.filter(account => account.active === true);
    const listed = active.length ? active : accounts;
    const accountText = listed.map(account => [account.label, account.description].filter(Boolean).join(' · ')).filter(Boolean).join(' / ');
    const value = [stateKey ? t(stateKey) : (state || t('agentStatus.unknown')), accountText ? `${t('agentStatus.account')}${t('agentStatus.colon')}${accountText}` : ''].filter(Boolean).join(' · ');
    rows.push({ key: 'auth', label: t('agentStatus.auth'), value });
    if (state === 'unauthenticated') warnings.push(t('agentStatus.authExpired'));
  }
  if (result.providers) {
    const providers = Array.isArray(result.providers.providers) ? result.providers.providers : [];
    const text = providers.map(provider => {
      const id = provider.providerId || '', apiType = provider.current?.apiType || '', baseUrl = provider.current?.baseUrl || '';
      const label = id && apiType && apiType !== id ? `${id}（${apiType}）` : (id || apiType);
      return [label, baseUrl].filter(Boolean).join(' · ');
    }).filter(Boolean).join(' | ');
    rows.push({ key: 'providers', label: t('agentStatus.providers'), value: text || t('agentStatus.noProviders') });
  }
  if (result.quota) {
    const pools = Array.isArray(result.quota.pools) ? result.quota.pools : [];
    const text = pools.length ? pools.map(pool => {
      const stateKey = { available: 'agentStatus.pool.available', exhausted: 'agentStatus.pool.exhausted', unavailable: 'agentStatus.pool.unavailable' }[pool.state];
      const meters = (Array.isArray(pool.meters) ? pool.meters : []).map(meter => {
        const name = meter.label || meter.meterId;
        const unit = meter.unit ? ' ' + meter.unit : '';
        if (meter.usedPercent != null) return `${name}${t('agentStatus.colon')}${t('agentStatus.meterPercent', { percent: meter.usedPercent })}`;
        if (meter.used != null && meter.limit != null) return `${name}${t('agentStatus.colon')}${t('agentStatus.meterAmount', { used: meter.used, limit: meter.limit, unit, remaining: meter.remaining ?? '—' })}`;
        if (meter.used != null) return `${name}${t('agentStatus.colon')}${t('agentStatus.meterUsed', { used: meter.used, unit })}`;
        if (meter.remaining != null) return `${name}${t('agentStatus.colon')}${t('agentStatus.meterRemaining', { remaining: meter.remaining, unit })}`;
        return name;
      }).join(t('agentStatus.listSeparator'));
      return [pool.label || pool.poolId, stateKey ? t(stateKey) : pool.state, meters].filter(Boolean).join(' · ');
    }).join(' | ') : t('agentStatus.noQuota');
    rows.push({ key: 'quota', label: t('agentStatus.quota'), value: text });
  }
  const errors = Object.entries(result.errors || {});
  if (errors.length) warnings.push(t('agentStatus.partial', { keys: errors.map(([key, value]) => `${t('agentStatus.' + key)}${t('agentStatus.colon')}${value}`).join(t('agentStatus.listSeparator')) }));
  return { rows, warnings };
}
