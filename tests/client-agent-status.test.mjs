import test from 'node:test';
import assert from 'node:assert/strict';
import { agentStatusMessages, agentStatusSummary } from '../src/client/agent-status-model.js';

function translator(lang) {
  const table = agentStatusMessages[lang];
  return (key, params = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
}

test('agent status summary turns raw ACP auth/providers/quota into readable rows and warnings', () => {
  const t = translator('zh');
  const authOnly = agentStatusSummary({ ok: true, supported: true, auth: { state: 'unauthenticated', accounts: [] } }, t);
  assert.deepEqual(authOnly.rows, [{ key: 'auth', label: '认证状态', value: '未认证' }]);
  assert.deepEqual(authOnly.warnings, ['Agent 认证未完成或已过期，请先重新登录该 Agent。']);
  const codex = agentStatusSummary({ ok: true, supported: true,
    auth: { state: 'authenticated', accounts: [{ label: 'Custom model gateway', description: 'ark', active: true }, { label: 'Other', description: 'old', active: false }] },
    providers: { providers: [{ providerId: 'openai', current: { apiType: 'openai', baseUrl: 'https://api.openai.com/v1' } }] },
    quota: { pools: [] } }, t);
  assert.deepEqual(codex.rows, [
    { key: 'auth', label: '认证状态', value: '已认证 · 当前账户：Custom model gateway · ark' },
    { key: 'providers', label: '模型服务', value: 'openai · https://api.openai.com/v1' },
    { key: 'quota', label: '配额', value: 'Agent 未上报配额数据（不代表没有额度）。' },
  ]);
  assert.deepEqual(codex.warnings, []);
  const claude = agentStatusSummary({ ok: true, supported: true, providers: { providers: [{ providerId: 'main', current: { apiType: 'anthropic', baseUrl: 'https://api.anthropic.com' } }] },
    quota: { pools: [{ poolId: 'p1', label: 'Plan', state: 'available', meters: [
      { meterId: 'm1', label: '5-hour', usedPercent: 42 },
      { meterId: 'm2', used: 3, limit: 10, remaining: 7, unit: 'tokens' },
      { meterId: 'm3', used: 5, unit: 'requests' },
      { meterId: 'm4', remaining: 8, unit: 'credits' },
      { meterId: 'm5' } ] }] },
    errors: { quota: 'partial' } }, translator('en'));
  assert.equal(claude.rows.find(row => row.key === 'providers').value, 'main（anthropic） · https://api.anthropic.com');
  assert.equal(claude.rows.find(row => row.key === 'quota').value,
    'Plan · available · 5-hour: 42% used; m2: 3/10 tokens used, 7 remaining; m3: 5 requests used; m4: 8 credits remaining; m5');
  assert.deepEqual(claude.warnings, ['Some information unavailable: Quota: partial']);
  assert.deepEqual(agentStatusSummary({ ok: true, supported: false, reason: 'acp_v1' }, t), { rows: [], warnings: ['该 Agent 使用 ACP v1，不提供登录、模型服务或配额信息。'] });
  assert.deepEqual(agentStatusSummary({ ok: true, supported: false, reason: 'unsupported' }, t), { rows: [], warnings: ['该 Agent 不提供登录、模型服务或配额信息。'] });
  assert.deepEqual(agentStatusSummary({ ok: false, error: { message: 'offline' } }, t), { rows: [], warnings: ['读取登录与配额信息失败: offline'] });
  assert.deepEqual(agentStatusSummary({ ok: true, supported: true, auth: { state: 'not_required' }, providers: { providers: [] } }, t),
    { rows: [{ key: 'auth', label: '认证状态', value: '无需认证' }, { key: 'providers', label: '模型服务', value: '未报告模型服务信息。' }], warnings: [] });
});
