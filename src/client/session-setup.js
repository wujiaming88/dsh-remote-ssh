import { ACP_AGENT_IDS, ACP_AGENTS, HOST_RUNTIME_AGENT_IDS } from '../../lib/acp-agents.js';
import React from 'react';
import { api, stream, useT, ui, formatError, NativeIcon, Select } from './shared.js';
import { AgentMark } from './agent-mark.js';
import { css as formCss } from './workspaces.js';
import { sessionBackendPayload, createSessionSelection, permissionValuesForAgent, permissionMessageKey, permissionScopeKey, sessionFormForAgent, previewChoices } from './session-setup-model.js';
import { agentStatusMessages, agentStatusSummary } from './agent-status-model.js';
import { mergeAgentStatus, mergeRemoteSessions } from './agent-control.js';

const h = React.createElement;
export const messages = {
  zh: {
    ...agentStatusMessages.zh,
    'session.setup.loading': '正在读取远端会话',
    'session.setup.loadingHint': '正在确认工作区与会话配置。',
    'session.setup.loadFailed': '无法读取远端会话配置',
    'session.setup.title': '新建远端会话',
    'session.setup.description': '选择 Agent 和权限',
    'session.setup.agentField': 'Agent',
    'session.setup.permissionField': '权限模式',
    'session.setup.modelField': '模型',
    'session.setup.reasoningField': '思考级别',
    'session.setup.modeField': 'Agent 模式（可选）',
    'session.setup.modeDefault': '跟随权限模式',
    'session.setup.modeHint': 'Agent 报告的额外模式；选择后会覆盖上面的权限模式。',
    'session.setup.systemPromptField': '附加系统指令（append）',
    'session.setup.systemPromptOverrideField': '系统指令（override）',
    'session.setup.systemPromptPlaceholder': '可选；会追加到 Agent 默认系统提示之后。',
    'session.setup.systemPromptOverridePlaceholder': '可选；会替换 Agent 默认系统提示。',
    'session.setup.systemPromptModeField': '系统指令发送方式',
    'session.setup.systemPromptAppend': '追加（append）',
    'session.setup.systemPromptOverride': '覆盖默认（override）',
    'session.setup.additionalDirectoriesField': '额外工作目录',
    'session.setup.mcpField': 'MCP servers（JSON）',
    'session.setup.runtimeHostField': '远端 Runtime 主机',
    'session.setup.runtimeHostHint': '选择运行 Claude Code / Codex 的远端主机；工具仍在本机 DSH 执行。',
    'session.setup.runtimeHostRequired': '请选择远端 Runtime 主机。',
    'session.setup.mcpPlaceholder': '[{"name":"example","type":"stdio","command":"/usr/bin/foo","args":[],"env":[]}]',
    'session.setup.mcpHint': '以 JSON 数组配置 MCP servers；stdio 的 command 需为绝对路径。敏感 env/headers 会保存到本地配置。',
    'session.setup.mcpV1Hint': '该 Agent 的 ACP v1 仅支持 HTTP MCP servers。',
    'session.setup.resumeField': '恢复远端会话 ID（可选）',
    'session.setup.resumeHint': '手动填写会话 ID，或从远端会话列表选择。',
    'session.setup.resumeClear': '清除',
    'session.setup.resumePick': '从远端会话列表选择',
    'session.setup.advanced': '高级设置',
    'session.setup.advancedHint': '按需配置；未填写时使用 Agent 默认值。',
    'session.setup.advancedEmpty': '未配置',
    'session.setup.advancedCount': '已配置 {count} 项',
    'session.setup.advancedReset': '重置高级设置',
    'session.setup.advancedDone': '完成',
    'session.setup.advancedNone': '当前 Agent 没有可配置的高级项。',
    'session.setup.directoriesAdd': '添加',
    'session.setup.directoriesInputLabel': '添加额外工作目录',
    'session.setup.directoriesPlaceholder': '/path/to/directory',
    'session.setup.directoriesEmpty': '尚未添加额外目录。',
    'session.setup.directoriesHint': '输入绝对路径后按回车添加，最多 16 个。',
    'session.setup.directoriesRemove': '移除 {path}',
    'session.setup.mcpFormat': '格式化 JSON',
    'session.setup.summaryResume': '恢复 {id}',
    'session.setup.previewLoading': '正在读取可用模型与思考级别…',
    'session.setup.v1Preview': '该 Agent 使用 ACP v1，无法在新建前预览模型、思考级别与 Agent 模式；开始会话后仍可调整。',
    'session.setup.previewUnavailable': '暂时无法读取可选配置，将使用 Agent 默认值；开始会话后仍可调整。',
    'session.setup.remoteSessions': '远端会话',
    'session.setup.remoteLoading': '正在读取远端会话…',
    'session.setup.remoteUnsupported': '该 Agent 不提供远端会话列表。',
    'session.setup.remoteV1': '该 Agent 不提供远端会话列表。',
    'session.setup.remoteEmpty': '没有远端会话。',
    'session.setup.remoteOpen': '打开',
    'session.setup.remoteMore': '加载更多',
    'session.setup.remoteStatus': '查询状态',
    'session.setup.remoteStatusLoading': '查询中…',
    'session.setup.remoteStatusFailed': '状态查询失败',
    'session.setup.remoteDeleteActive': '远端会话仍在运行，请先在会话菜单中结束远端会话，再删除。',
    'session.setup.remoteDelete': '删除',
    'session.setup.remoteConfirmDelete': '确认删除',
    'session.setup.remoteLive': '列表会自动更新',
    'session.setup.remoteLiveError': '实时更新已断开，当前显示上次读取结果。',
    'session.setup.choose': '请选择 Agent',
    'session.setup.invalid': '请选择 Agent 和有效的权限模式。',
    'session.setup.invalidDirectories': '额外工作目录必须是绝对路径，每行一个，最多 16 个。',
    'session.setup.invalidMcp': 'MCP servers 必须是非空 JSON 数组，每项包含 name 与 type。',
    'session.setup.overridePrompt': '覆盖默认系统提示时，请填写系统指令。',
    'session.setup.agentStatus': '登录与配额',
    'session.setup.agentStatusLoading': '正在读取登录与配额信息…',
    'session.setup.agentStatusLiveError': '实时更新已断开，当前显示上次读取结果。',
    'session.setup.start': '开始会话',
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
    ...agentStatusMessages.en,
    'session.setup.loading': 'Loading remote session',
    'session.setup.loadingHint': 'Checking workspace and session configuration.',
    'session.setup.loadFailed': 'Could not load remote session configuration',
    'session.setup.title': 'New remote session',
    'session.setup.description': 'Choose an Agent and permissions',
    'session.setup.agentField': 'Agent',
    'session.setup.permissionField': 'Permission mode',
    'session.setup.modelField': 'Model',
    'session.setup.reasoningField': 'Thinking level',
    'session.setup.modeField': 'Agent mode (optional)',
    'session.setup.modeDefault': 'Follow permission mode',
    'session.setup.modeHint': 'Extra modes the Agent reports; choosing one overrides the permission mode above.',
    'session.setup.systemPromptField': 'Additional system instructions (append)',
    'session.setup.systemPromptOverrideField': 'System instructions (override)',
    'session.setup.systemPromptPlaceholder': "Optional; appended after the Agent's default system prompt.",
    'session.setup.systemPromptOverridePlaceholder': "Optional; replaces the Agent's default system prompt.",
    'session.setup.systemPromptModeField': 'System instruction delivery',
    'session.setup.systemPromptAppend': 'Append',
    'session.setup.systemPromptOverride': 'Override default',
    'session.setup.additionalDirectoriesField': 'Additional directories',
    'session.setup.mcpField': 'MCP servers (JSON)',
    'session.setup.runtimeHostField': 'Remote runtime host',
    'session.setup.runtimeHostHint': 'Choose the remote host running Claude Code / Codex; tools still run on the local DSH host.',
    'session.setup.runtimeHostRequired': 'Choose a remote runtime host.',
    'session.setup.mcpPlaceholder': '[{"name":"example","type":"stdio","command":"/usr/bin/foo","args":[],"env":[]}]',
    'session.setup.mcpHint': 'Configure MCP servers as a JSON array; a stdio command must be absolute. Sensitive env/headers are saved to the local config.',
    'session.setup.mcpV1Hint': 'This Agent\'s ACP v1 supports HTTP MCP servers only.',
    'session.setup.resumeField': 'Resume remote session ID (optional)',
    'session.setup.resumeHint': 'Enter a session ID, or choose one from the remote sessions.',
    'session.setup.resumeClear': 'Clear',
    'session.setup.resumePick': 'Choose from remote sessions',
    'session.setup.advanced': 'Advanced settings',
    'session.setup.advancedHint': 'Optional. Unfilled fields use the Agent defaults.',
    'session.setup.advancedEmpty': 'Not configured',
    'session.setup.advancedCount': '{count} configured',
    'session.setup.advancedReset': 'Reset advanced settings',
    'session.setup.advancedDone': 'Done',
    'session.setup.advancedNone': 'This Agent has no configurable advanced settings.',
    'session.setup.directoriesAdd': 'Add',
    'session.setup.directoriesInputLabel': 'Add additional directory',
    'session.setup.directoriesPlaceholder': '/path/to/directory',
    'session.setup.directoriesEmpty': 'No additional directories added.',
    'session.setup.directoriesHint': 'Enter an absolute path and press Enter; up to 16.',
    'session.setup.directoriesRemove': 'Remove {path}',
    'session.setup.mcpFormat': 'Format JSON',
    'session.setup.summaryResume': 'Restore {id}',
    'session.setup.previewLoading': 'Loading available models and thinking levels…',
    'session.setup.v1Preview': 'This Agent uses ACP v1, so model, thinking-level and Agent-mode preview are unavailable before the session starts; you can still adjust them after it starts.',
    'session.setup.previewUnavailable': 'Could not load the optional configuration; Agent defaults will be used, and you can adjust them after the session starts.',
    'session.setup.remoteSessions': 'Remote sessions',
    'session.setup.remoteLoading': 'Loading remote sessions…',
    'session.setup.remoteUnsupported': 'This Agent does not provide remote session listing.',
    'session.setup.remoteV1': 'This Agent does not provide remote session listing.',
    'session.setup.remoteEmpty': 'No remote sessions.',
    'session.setup.remoteOpen': 'Open',
    'session.setup.remoteMore': 'Load more',
    'session.setup.remoteStatus': 'Status',
    'session.setup.remoteStatusLoading': 'Checking…',
    'session.setup.remoteStatusFailed': 'Status check failed',
    'session.setup.remoteDeleteActive': 'The remote session is still running. End it from the session menu before deleting it.',
    'session.setup.remoteDelete': 'Delete',
    'session.setup.remoteConfirmDelete': 'Confirm delete',
    'session.setup.remoteLive': 'Updates automatically',
    'session.setup.remoteLiveError': 'Live updates are disconnected; showing the last result.',
    'session.setup.choose': 'Choose an Agent',
    'session.setup.invalid': 'Choose an Agent and a valid permission mode.',
    'session.setup.invalidDirectories': 'Additional directories must be absolute paths, one per line, at most 16.',
    'session.setup.invalidMcp': 'MCP servers must be a non-empty JSON array of objects with name and type.',
    'session.setup.overridePrompt': 'Enter system instructions when overriding the default system prompt.',
    'session.setup.agentStatus': 'Sign-in & quota',
    'session.setup.agentStatusLoading': 'Loading sign-in and quota information…',
    'session.setup.agentStatusLiveError': 'Live updates are disconnected; showing the last result.',
    'session.setup.start': 'Start session',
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
.rssh-session-setup-form{width:100%;max-width:560px;box-sizing:border-box;margin:auto}
.rssh-session-setup-hero{text-align:center;margin-bottom:20px}
.rssh-session-setup-hero h2{font-size:26px;line-height:32px;font-weight:500;margin:0}
.rssh-session-setup-hero .rssh-flow-muted{margin:4px 0 0;font-size:14px;line-height:22px}
.rssh-session-setup-workspace{display:flex;align-items:flex-start;gap:8px;min-width:0;max-width:100%;margin:0;padding:0 0 12px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.rssh-session-setup-workspace > svg{flex:none;margin-top:1px;color:var(--dsw-alias-label-tertiary)}
.rssh-session-setup-workspace-path{flex:1;min-width:0;color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code, ui-monospace, monospace);font-size:12px;line-height:18px;white-space:normal;overflow-wrap:anywhere}
/* The app's own composer surface: radius, fill and elevation as DSH 0.3.0 InputBar draws them. */
.rssh-session-setup-panel{display:flex;flex-direction:column;gap:12px;padding:16px 16px 12px;border:0;border-radius:var(--dsw-radius-panel);background:var(--dsw-specific-input-major);--dsw-elevation-stroke-color:var(--dsw-alias-border-l2);box-shadow:var(--dsw-elevation-soft)}
.rssh-session-setup-chips{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;min-width:0}
.rssh-session-setup-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.rssh-session-setup-field-label{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.rssh-session-setup-field .rssh-selector{box-sizing:border-box;width:100%;max-width:none;height:40px;min-height:40px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);justify-content:flex-start;text-align:left;font-size:13px;line-height:20px}
.rssh-session-setup-field .rssh-selector > .rssh-selector-label{flex:1;text-align:left}
.rssh-session-setup-field .rssh-selector > svg:last-child{flex:none;margin-left:auto}
.rssh-session-setup-systemPrompt{box-sizing:border-box;width:100%;min-height:72px;resize:vertical;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px}
.rssh-session-setup-systemPrompt::placeholder{color:var(--dsw-alias-label-caption)}
.rssh-session-setup-textarea{box-sizing:border-box;width:100%;min-height:60px;resize:vertical;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px}
.rssh-session-setup-textarea::placeholder{color:var(--dsw-alias-label-caption)}
.rssh-session-setup-input{box-sizing:border-box;width:100%;height:36px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px}
.rssh-session-setup-input::placeholder{color:var(--dsw-alias-label-caption)}
.rssh-session-setup-inline{display:flex;align-items:center;gap:8px;min-width:0}
.rssh-session-setup-inline > :first-child{flex:1;min-width:0}
.rssh-session-setup-clear{border:0;background:none;padding:0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;text-decoration:underline}
.rssh-session-setup-resumePick{display:flex;min-width:0}
.rssh-session-setup-fieldHead{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.rssh-session-setup-fieldHead .rssh-session-setup-field-label{margin:0}
.rssh-session-setup-fieldAction{margin-right:-6px}
.rssh-session-setup-code{font-family:var(--ds-font-family-code, ui-monospace, monospace);font-size:12px;line-height:18px;tab-size:2}
.rssh-session-setup-advanced{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;min-height:42px;padding:0 10px 0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.rssh-session-setup-advanced > svg:first-child{flex:none;color:var(--dsw-alias-label-secondary)}
.rssh-session-setup-advanced > svg:last-child{flex:none;color:var(--dsw-alias-label-tertiary)}
.rssh-session-setup-advancedTitle{flex:none;font-weight:500}
.rssh-session-setup-advancedSummary{flex:1;min-width:0;text-align:right;color:var(--dsw-alias-label-tertiary);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rssh-session-setup-advanced[data-configured="true"] .rssh-session-setup-advancedSummary{color:var(--dsw-alias-label-secondary)}
.rssh-session-setup-advanced:disabled{opacity:.5;cursor:default}
.rssh-session-setup-tools{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin:0 -6px}
.rssh-session-setup-secondary{display:flex;align-items:center;gap:4px;flex-wrap:wrap;min-width:0}
.rssh-session-setup-tools .rssh-session-setup-secondaryButton{display:inline-flex;align-items:center;gap:6px;padding:0 6px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.rssh-session-setup-directoryList{display:flex;flex-direction:column;gap:6px}
.rssh-session-setup-directory{display:flex;align-items:center;gap:8px;min-width:0;padding:6px 8px 6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}
.rssh-session-setup-directory > svg{flex:none;color:var(--dsw-alias-label-tertiary)}
.rssh-session-setup-directory-path{flex:1;min-width:0;font-family:var(--ds-font-family-code, ui-monospace, monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.rssh-session-setup-directoryRemove{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.rssh-session-setup-directoryRemove:disabled{opacity:.5;cursor:default}
.rssh-session-setup-directoryEmpty{padding:8px 10px;border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.rssh-session-setup-directoryInput{display:flex;align-items:center;gap:8px;min-width:0}
.rssh-session-setup-directoryInput .rssh-session-setup-input{flex:1;min-width:0}
.rssh-native-modal.rssh-session-setup-advancedDialog{width:min(680px, calc(100vw - 32px));max-width:680px}
.rssh-session-setup-advancedDialog .rssh-native-modal-body{max-height:min(68vh, 640px);overflow-y:auto}
.rssh-session-setup-advancedDialog .rssh-native-modal-footer{justify-content:space-between}
.rssh-session-setup-advancedBody{display:flex;flex-direction:column;gap:14px;min-width:0}
.rssh-session-setup-advancedBody > .rssh-session-setup-tools{margin:0 -6px;padding-bottom:12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rssh-session-setup-remote{display:flex;flex-direction:column;gap:8px}
.rssh-session-setup-remoteList{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}
.rssh-session-setup-remoteRow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;align-items:center}
.rssh-session-setup-remoteTitle{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rssh-session-setup-remoteMeta{grid-column:1;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.rssh-session-setup-remoteActions{grid-row:1 / span 3;grid-column:2;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.rssh-session-setup-remoteAction{border:0;background:none;padding:0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;text-decoration:underline}
.rssh-session-setup-remoteAction:disabled{opacity:.5;cursor:default}
.rssh-session-setup-remoteDelete{border:0;background:none;padding:0;color:var(--dsw-alias-state-error-primary);font:inherit;font-size:12px;cursor:pointer;text-decoration:underline}
.rssh-session-setup-remoteDelete:disabled{opacity:.5;cursor:default}
.rssh-session-setup-remoteStatus{grid-column:1 / -1;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.rssh-session-setup-remoteMore{align-self:flex-start;border:0;background:none;padding:0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;text-decoration:underline}
.rssh-session-setup-remoteMore:disabled{opacity:.5;cursor:default}
.rssh-session-setup-agentStatus{display:flex;flex-direction:column;gap:8px}
.rssh-session-setup-agentStatusBox{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.rssh-session-setup-agentStatusRow{display:flex;flex-direction:column;gap:2px;min-width:0}
.rssh-session-setup-agentStatusLabel{color:var(--dsw-alias-label-tertiary);font-size:11px}
.rssh-session-setup-agentStatusValue{color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.rssh-session-setup-note{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere}
.rssh-session-setup-summary{flex:1 1 160px;min-width:0;margin-right:auto;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rssh-session-setup-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px 12px;flex-wrap:wrap;min-width:0;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
@media(hover:hover){.rssh-session-setup-field .rssh-selector:hover:not(:disabled){border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover)}}
@media(hover:hover){.rssh-session-setup-advanced:hover:not(:disabled){border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover)}}
@media(hover:hover){.rssh-session-setup-directoryRemove:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
@media(max-width:560px){.rssh-session-setup{padding:20px 12px}.rssh-session-setup-chips{grid-template-columns:1fr}.rssh-session-setup-summary{flex-basis:100%}.rssh-session-setup-directoryInput{flex-wrap:wrap}.rssh-native-modal.rssh-session-setup-advancedDialog{width:calc(100vw - 24px);max-width:calc(100vw - 24px)}.rssh-session-setup-advancedDialog .rssh-native-modal-header,.rssh-session-setup-advancedDialog .rssh-native-modal-description,.rssh-session-setup-advancedDialog .rssh-native-modal-body,.rssh-session-setup-advancedDialog .rssh-native-modal-footer{padding-left:16px;padding-right:16px}.rssh-session-setup-advancedDialog .rssh-native-modal-body{max-height:min(64vh, 560px)}}
`;

const EMPTY_PREVIEW = { loading: false, supported: false, reason: 'none', model: null, reasoning: null, mode: null, features: {} };
const EMPTY_REMOTE = { open: false, loading: false, supported: false, reason: 'none', sessions: [], nextCursor: null, error: null, pendingDelete: null, live: false, liveReason: '', liveError: null };
const EMPTY_AGENT_STATUS = { open: false, loading: false, result: null, error: null, liveError: null };

export function SessionSetup({ backend, onSelected }) {
  const t = useT();
  const defaults = backend?.hostRuntime && backend.workspace?.defaults && typeof backend.workspace.defaults === 'object' ? backend.workspace.defaults : null;
  const defaultAgent = defaults && HOST_RUNTIME_AGENT_IDS.includes(defaults.agent) ? defaults.agent : '';
  const initial = defaultAgent ? sessionFormForAgent(defaultAgent) : { type: '', permission: '', confirmBypass: false, model: '', reasoningEffort: '', systemPrompt: '', modeId: '', systemPromptMode: 'append', additionalDirectoriesText: '', mcpServersText: '', resumeSessionId: '' };
  const [form, setForm] = React.useState({ ...initial,
    ...(defaultAgent && defaults.permission && defaults.permission !== 'bypass' && permissionValuesForAgent(defaultAgent).includes(defaults.permission) ? { permission: defaults.permission } : {}),
    runtimeProfileId: defaults?.profileId || '' });
  const [runtimeProfiles, setRuntimeProfiles] = React.useState([]);
  const [runtimeProfilesError, setRuntimeProfilesError] = React.useState('');
  const [preview, setPreview] = React.useState(EMPTY_PREVIEW);
  const [remote, setRemote] = React.useState(EMPTY_REMOTE);
  const [agentStatus, setAgentStatus] = React.useState(EMPTY_AGENT_STATUS);
  const [sessionStatuses, setSessionStatuses] = React.useState({});
  const [status, setStatus] = React.useState({ busy: false, error: null });
  const [error, setError] = React.useState('');
  const [confirmation, setConfirmation] = React.useState(false), [acknowledged, setAcknowledged] = React.useState(false);
  const [advancedOpen, setAdvancedOpen] = React.useState(false);
  const [directoryDraft, setDirectoryDraft] = React.useState('');
  const [resumePicking, setResumePicking] = React.useState(false);
  const controller = React.useRef(null), latest = React.useRef(onSelected); latest.current = onSelected;
  const remoteToken = React.useRef(0), currentType = React.useRef(form.type); currentType.current = form.type;
  const advancedBodyRef = React.useRef(null);
  React.useLayoutEffect(() => {
    const selection = createSessionSelection({ request: api, changed: setStatus, selected: result => latest.current(result) });
    controller.current = selection;
    return () => selection.dispose();
  }, [backend.sessionId]);
  React.useEffect(() => {
    if (!backend.hostRuntime) return;
    let alive = true;
    Promise.all([api('listProfiles'), api('getHostPreferences')]).then(([profiles, preferences]) => {
      if (!alive) return;
      if (!profiles?.ok) { setRuntimeProfilesError(formatError(profiles)); return; }
      const list = Array.isArray(profiles.profiles) ? profiles.profiles : [];
      setRuntimeProfiles(list);
      const preferred = preferences?.ok && preferences.hostRuntime?.defaultProfileId;
      setForm(current => {
        if (!list.length) return current;
        if (current.runtimeProfileId && list.some(profile => profile.id === current.runtimeProfileId)) return current;
        return { ...current, runtimeProfileId: list.some(profile => profile.id === preferred) ? preferred : list[0].id };
      });
    }).catch(error => { if (alive) setRuntimeProfilesError(formatError(error)); });
    return () => { alive = false; };
  }, [backend.sessionId, backend.hostRuntime]);
  React.useEffect(() => {
    if (!form.type) { setPreview(EMPTY_PREVIEW); return; }
    const type = form.type;
    let alive = true;
    setPreview(current => ({ ...current, loading: true }));
    api('acpSessionOptions', { sessionId: backend.sessionId, agent: type, ...(backend.hostRuntime && form.runtimeProfileId ? { runtimeProfileId: form.runtimeProfileId } : {}) }).then(result => {
      if (!alive) return;
      if (!result?.ok) { setPreview({ ...EMPTY_PREVIEW, reason: 'unavailable' }); return; }
      if (result.supported === false) {
        setPreview({ ...EMPTY_PREVIEW, reason: result.reason || 'unavailable', features: result.features || {} }); return;
      }
      const choices = previewChoices(result);
      setPreview({ loading: false, supported: true, reason: 'ok', ...choices, features: choices.features || {} });
      setForm(current => current.type !== type ? current : { ...current,
        model: current.model || choices.model?.currentValue || '',
        reasoningEffort: current.reasoningEffort || choices.reasoning?.currentValue || '' });
    }).catch(() => { if (alive) setPreview({ ...EMPTY_PREVIEW, reason: 'unavailable' }); });
    return () => { alive = false; };
  }, [form.type, form.runtimeProfileId, backend.sessionId, backend.hostRuntime]);
  React.useEffect(() => {
    if (!advancedOpen || !remote.open || !form.type) return;
    const token = ++remoteToken.current;
    let alive = true;
    let watch = null;
    setRemote(current => ({ ...current, loading: true, error: null }));
    api('acpRemoteSessions', { sessionId: backend.sessionId, agent: form.type }).then(result => {
      if (!alive || token !== remoteToken.current) return;
      if (!result?.ok) { setRemote(current => ({ ...current, loading: false, error: result })); return; }
      setRemote(current => ({ ...current, loading: false, supported: result.supported !== false, reason: result.reason || 'ok',
        sessions: Array.isArray(result.sessions) ? result.sessions : [], nextCursor: result.nextCursor || null, error: null, pendingDelete: null,
        live: false, liveReason: '', liveError: null }));
      if (result.supported !== false && result.features?.listSubscribe === true) {
        watch = new AbortController();
        stream('acpControlEvents', { sessionId: backend.sessionId, agent: form.type, topics: ['sessions'] }, watch.signal, event => {
          if (!alive || token !== remoteToken.current) return;
          setRemote(current => mergeRemoteSessions(current, event));
        }).catch(error => {
          if (alive && token === remoteToken.current && error?.code !== 'cancelled') {
            setRemote(current => ({ ...current, live: false, liveError: { code: error?.code || 'stream_error', error: String(error?.message || error) } }));
          }
        });
      }
    }).catch(error => { if (alive && token === remoteToken.current) setRemote(current => ({ ...current, loading: false, error })); });
    return () => { alive = false; watch?.abort(); };
  }, [advancedOpen, remote.open, form.type, backend.sessionId]);
  React.useEffect(() => {
    if (!advancedOpen || !agentStatus.open || !form.type) return;
    let alive = true;
    let watch = null;
    setAgentStatus(current => ({ ...current, loading: true, error: null, liveError: null }));
    api('acpAgentStatus', { sessionId: backend.sessionId, agent: form.type }).then(result => {
      if (!alive) return;
      setAgentStatus({ open: true, loading: false, result, error: null, liveError: null });
      const features = result?.features || {};
      if (result?.supported !== false && (features.providers || features.authStatus || features.quota)) {
        watch = new AbortController();
        stream('acpControlEvents', { sessionId: backend.sessionId, agent: form.type, topics: ['status'] }, watch.signal, event => {
          if (alive) setAgentStatus(current => ({ ...current, result: mergeAgentStatus(current.result, event) }));
        }).catch(error => {
          if (alive && error?.code !== 'cancelled') setAgentStatus(current => ({ ...current, liveError: { code: error?.code || 'stream_error', error: String(error?.message || error) } }));
        });
      }
    }).catch(error => { if (alive) setAgentStatus({ open: true, loading: false, result: null, error }); });
    return () => { alive = false; watch?.abort(); };
  }, [advancedOpen, agentStatus.open, form.type, backend.sessionId]);
  const disabled = status.busy || backend.archived === true;
  const clearError = () => { setError(''); setStatus(current => ({ ...current, error: null })); };
  const change = (key, value) => {
    if (key === 'type') {
      setForm(current => ({ ...current, ...sessionFormForAgent(value), systemPrompt: current.systemPrompt, runtimeProfileId: current.runtimeProfileId }));
      setPreview(EMPTY_PREVIEW);
      remoteToken.current++;
      setRemote(EMPTY_REMOTE);
      setAgentStatus(EMPTY_AGENT_STATUS);
      setSessionStatuses({});
      setConfirmation(false); setAcknowledged(false);
      setAdvancedOpen(false); setDirectoryDraft(''); setResumePicking(false);
    } else {
      // A confirmed Bypass risk acknowledgement belongs to that permission choice. Changing the model,
      // thinking level or an advanced field must keep it; only switching the permission itself clears it
      // (and changing the Agent starts the form over through sessionFormForAgent).
      setForm(current => ({ ...current, [key]: value, ...(key === 'permission' ? { confirmBypass: false, modeId: '' } : {}) }));
    }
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
    setForm(current => ({ ...current, permission: 'bypass', confirmBypass: true, modeId: '' }));
    cancelConfirmation(); clearError();
  };
  const directories = String(form.additionalDirectoriesText || '').split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  function addDirectories() {
    const additions = directoryDraft.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    if (!additions.length) return;
    const next = [...new Set([...directories, ...additions])];
    if (next.length > 16 || next.some(value => value.length > 1024 || !value.startsWith('/') || /[\u0000-\u001f\u007f]/.test(value))) {
      setError(t('session.setup.invalidDirectories')); return;
    }
    setForm(current => ({ ...current, additionalDirectoriesText: next.join('\n') }));
    setDirectoryDraft(''); clearError();
  }
  function removeDirectory(value) {
    setForm(current => ({ ...current, additionalDirectoriesText: String(current.additionalDirectoriesText || '')
      .split(/\r?\n/).map(item => item.trim()).filter(Boolean).filter(item => item !== value).join('\n') }));
    clearError();
  }
  function formatMcp() {
    try {
      const servers = JSON.parse(String(form.mcpServersText || '').trim());
      if (!Array.isArray(servers) || servers.some(server => !server || typeof server !== 'object' || typeof server.name !== 'string' || !server.name || typeof server.type !== 'string')) throw new Error('invalid');
      setForm(current => ({ ...current, mcpServersText: JSON.stringify(servers, null, 2) }));
      clearError();
    } catch { setError(t('session.setup.invalidMcp')); }
  }
  function resetAdvanced() {
    setForm(current => ({ ...current, modeId: '', systemPrompt: '', systemPromptMode: 'append', additionalDirectoriesText: '', mcpServersText: '', resumeSessionId: '' }));
    setDirectoryDraft(''); clearError();
  }
  function submit(event) {
    event.preventDefault();
    if (disabled || confirmation) return;
    if (backend.hostRuntime && !form.runtimeProfileId) { setError(t('session.setup.runtimeHostRequired')); return; }
    const payload = sessionBackendPayload(backend.sessionId, form);
    if (payload.error) {
      const keys = { bypassConfirm: 'session.setup.riskAcknowledge', overridePrompt: 'session.setup.overridePrompt',
        directories: 'session.setup.invalidDirectories', mcp: 'session.setup.invalidMcp' };
      const key = keys[payload.error] || 'session.setup.invalid';
      setError(t(key, payload.error === 'bypassConfirm' ? { mode: t(permissionMessageKey(form.type, 'bypass')) } : {}));
      if (payload.error === 'overridePrompt' || payload.error === 'directories' || payload.error === 'mcp') setAdvancedOpen(true);
      return;
    }
    clearError(); void controller.current?.submit(payload.value);
  }
  // Each Agent's row carries the Agent's own mark, as the session list shows it, and so does the trigger for the Agent chosen.
  const agentIds = backend.hostRuntime ? HOST_RUNTIME_AGENT_IDS : ACP_AGENT_IDS;
  const agents = agentIds.map(id => ({ id, label: ACP_AGENTS[id].label, icon: h(AgentMark, { agent: id }) }));
  const permissions = permissionValuesForAgent(form.type).map(value => ({ id: value, label: t(permissionMessageKey(form.type, value)) }));
  const invalidPermission = !!form.type && !permissions.some(option => option.id === form.permission);
  const permissionControl = invalidPermission
    ? h('div', { role: 'alert', className: 'rssh-flow-error' }, t('session.setup.invalid'))
    : h(Select, { label: t('rssh.flow.permission'), value: form.permission, options: permissions, disabled: disabled || permissionValuesForAgent(form.type).length < 2, align: 'start', className: 'rssh-session-setup-permission', icon: h(NativeIcon, { name: 'permission', size: 16 }), onChange: choosePermission });
  const previewField = (option, key, label) => option && option.options.length
    ? h('div', { className: 'rssh-session-setup-field', key },
      h('span', { className: 'rssh-session-setup-field-label' }, label),
      h(Select, { label, value: form[key] || option.currentValue, options: option.options, disabled, align: 'start', onChange: value => change(key, value) }))
    : null;
  const previewFields = preview.supported ? h('div', { className: 'rssh-session-setup-chips' },
    previewField(preview.model, 'model', t('session.setup.modelField')),
    previewField(preview.reasoning, 'reasoningEffort', t('session.setup.reasoningField'))) : null;
  const features = preview.features || {};
  const mappedModes = new Set(Object.values(ACP_AGENTS[form.type]?.permissionModes || {}));
  const extraModes = (preview.mode?.options || []).filter(option => !mappedModes.has(option.id));
  const modeOptions = [{ id: '', label: t('session.setup.modeDefault') }, ...extraModes];
  const showSystemPrompt = preview.supported || features.systemPrompt === true;
  const systemPromptOverride = features.systemPromptOverride === true && form.systemPromptMode === 'override';
  const showMcpV1Hint = features.mcp && !features.mcpStdio && !features.mcpAcp;
  const toggleRemote = () => {
    remoteToken.current++;
    setResumePicking(false);
    setRemote(current => ({ ...current, open: !current.open, error: null, pendingDelete: null, loading: false,
      ...(current.open ? { sessions: [], supported: false, reason: 'none', nextCursor: null, live: false, liveReason: '', liveError: null } : {}) }));
  };
  function pickRemote() {
    setResumePicking(true);
    setRemote(current => current.open ? { ...current, error: null, pendingDelete: null } : { ...EMPTY_REMOTE, open: true });
    // The remote list sits at the top of the advanced dialog; bring it into view when chosen from the resume field.
    if (advancedBodyRef.current) advancedBodyRef.current.scrollTop = 0;
  }
  const toggleAgentStatus = () => setAgentStatus(current => ({ ...current, open: !current.open, result: current.open ? null : current.result, error: null, liveError: null }));
  async function loadMoreRemote() {
    if (remote.loading || !remote.nextCursor) return;
    const token = remoteToken.current;
    setRemote(current => ({ ...current, loading: true, error: null }));
    try {
      const result = await api('acpRemoteSessions', { sessionId: backend.sessionId, agent: form.type, cursor: remote.nextCursor });
      if (token !== remoteToken.current) return;
      if (!result?.ok) { setRemote(current => ({ ...current, loading: false, error: result })); return; }
      setRemote(current => {
        const seen = new Set(current.sessions.map(item => item.sessionId));
        const more = (Array.isArray(result.sessions) ? result.sessions : []).filter(item => !seen.has(item.sessionId));
        return { ...current, loading: false, error: null, supported: result.supported !== false, reason: result.reason || 'ok',
          sessions: [...current.sessions, ...more], nextCursor: result.nextCursor || null };
      });
    } catch (error) { if (token === remoteToken.current) setRemote(current => ({ ...current, loading: false, error })); }
  }
  async function deleteRemote(session) {
    if (remote.pendingDelete !== session.sessionId) { setRemote(current => ({ ...current, pendingDelete: session.sessionId, error: null })); return; }
    setRemote(current => ({ ...current, loading: true, error: null }));
    try {
      const result = await api('acpDeleteRemoteSession', { sessionId: backend.sessionId, agent: form.type, remoteSessionId: session.sessionId });
      if (!result?.ok) { setRemote(current => ({ ...current, loading: false, error: result, pendingDelete: null })); return; }
      setRemote(current => ({ ...current, loading: false, pendingDelete: null, sessions: current.sessions.filter(item => item.sessionId !== session.sessionId) }));
      if (form.resumeSessionId === session.sessionId) setForm(current => ({ ...current, resumeSessionId: '' }));
    } catch (error) { setRemote(current => ({ ...current, loading: false, error, pendingDelete: null })); }
  }
  const remoteErrorText = failure => failure?.code === 'session_active' ? t('session.setup.remoteDeleteActive') : formatError(failure);
  const openRemote = session => {
    setForm(current => ({ ...current, resumeSessionId: String(session.sessionId) }));
    clearError();
    if (resumePicking) {
      setResumePicking(false);
      remoteToken.current++;
      setRemote(EMPTY_REMOTE);
    }
  };
  async function querySessionStatus(session) {
    const type = form.type;
    setSessionStatuses(current => ({ ...current, [session.sessionId]: { loading: true } }));
    try {
      const result = await api('acpSessionStatus', { sessionId: backend.sessionId, agent: type, remoteSessionId: session.sessionId });
      if (currentType.current !== type) return;
      setSessionStatuses(current => ({ ...current, [session.sessionId]: { loading: false, result: result?.ok ? result : null, error: result?.ok ? null : result } }));
    } catch (error) {
      if (currentType.current !== type) return;
      setSessionStatuses(current => ({ ...current, [session.sessionId]: { loading: false, result: null, error } }));
    }
  }
  const sessionStatusText = state => state.loading ? t('session.setup.remoteStatusLoading')
    : state.error ? `${t('session.setup.remoteStatusFailed')}: ${formatError(state.error)}`
      : state.result ? [state.result.status, state.result.state].filter(Boolean).join(' · ') : '';
  function agentStatusRows(result) {
    const view = agentStatusSummary(result, t);
    const rows = view.rows.map(row => h('div', { className: 'rssh-session-setup-agentStatusRow', key: row.key },
      h('span', { className: 'rssh-session-setup-agentStatusLabel' }, row.label),
      h('span', { className: 'rssh-session-setup-agentStatusValue' }, row.value)));
    for (const [index, warning] of view.warnings.entries()) rows.push(h('div', { className: 'rssh-session-setup-note', role: 'alert', key: 'warning' + index }, warning));
    return rows;
  }
  const errorBlock = error || status.error ? h('div', { role: 'alert', className: 'rssh-flow-error' }, error || formatError(status.error)) : null;
  const advancedCount = [form.modeId, form.systemPrompt.trim(), form.additionalDirectoriesText.trim(), form.mcpServersText.trim(), form.resumeSessionId.trim()].filter(Boolean).length;
  const advancedSummary = advancedCount ? t('session.setup.advancedCount', { count: advancedCount }) : t('session.setup.advancedEmpty');
  const selectionSummary = [
    form.type ? ACP_AGENTS[form.type]?.label || form.type : '',
    form.type && form.permission && !invalidPermission ? t(permissionMessageKey(form.type, form.permission)) : '',
    form.resumeSessionId.trim() ? t('session.setup.summaryResume', { id: form.resumeSessionId.trim() }) : '',
  ].filter(Boolean).join(' · ');
  const advancedFields = [];
  if (preview.supported && extraModes.length) advancedFields.push(h('div', { className: 'rssh-session-setup-field', key: 'mode' },
    h('span', { className: 'rssh-session-setup-field-label' }, t('session.setup.modeField')),
    h(Select, { label: t('session.setup.modeField'), value: form.modeId, options: modeOptions, disabled, align: 'start', onChange: value => change('modeId', value) }),
    h('span', { className: 'rssh-session-setup-note' }, t('session.setup.modeHint'))));
  if (showSystemPrompt) advancedFields.push(h('div', { className: 'rssh-session-setup-field', key: 'systemPrompt' },
    features.systemPromptOverride ? h('div', { className: 'rssh-session-setup-field' },
      h('span', { className: 'rssh-session-setup-field-label' }, t('session.setup.systemPromptModeField')),
      h(Select, { label: t('session.setup.systemPromptModeField'), value: form.systemPromptMode, options: [
        { id: 'append', label: t('session.setup.systemPromptAppend') },
        { id: 'override', label: t('session.setup.systemPromptOverride') }], disabled, align: 'start',
        onChange: value => change('systemPromptMode', value) })) : null,
    h('label', { className: 'rssh-session-setup-field-label', htmlFor: 'rssh-session-system-prompt' },
      t(systemPromptOverride ? 'session.setup.systemPromptOverrideField' : 'session.setup.systemPromptField')),
    h('textarea', { id: 'rssh-session-system-prompt', className: 'rssh-session-setup-systemPrompt', rows: 4, value: form.systemPrompt, disabled,
      placeholder: t(systemPromptOverride ? 'session.setup.systemPromptOverridePlaceholder' : 'session.setup.systemPromptPlaceholder'),
      onChange: event => change('systemPrompt', event.target.value) })));
  if (features.additionalDirectories) advancedFields.push(h('div', { className: 'rssh-session-setup-field', key: 'directories' },
    h('label', { className: 'rssh-session-setup-field-label', htmlFor: 'rssh-session-additional-directory-input' }, t('session.setup.additionalDirectoriesField')),
    directories.length ? h('div', { className: 'rssh-session-setup-directoryList' }, directories.map(path => h('div', { className: 'rssh-session-setup-directory', key: path },
      h(NativeIcon, { name: 'folder', size: 14 }),
      h('span', { className: 'rssh-session-setup-directory-path', dir: 'ltr', title: path }, path),
      h('button', { type: 'button', className: 'rssh-session-setup-directoryRemove', disabled, title: t('session.setup.directoriesRemove', { path }),
        'aria-label': t('session.setup.directoriesRemove', { path }), onClick: () => removeDirectory(path) }, h(NativeIcon, { name: 'close', size: 12 })))))
      : h('div', { className: 'rssh-session-setup-directoryEmpty' }, t('session.setup.directoriesEmpty')),
    h('div', { className: 'rssh-session-setup-directoryInput' },
      h('input', { id: 'rssh-session-additional-directory-input', className: 'rssh-session-setup-input', type: 'text', value: directoryDraft, disabled,
        placeholder: t('session.setup.directoriesPlaceholder'), 'aria-label': t('session.setup.directoriesInputLabel'),
        onChange: event => setDirectoryDraft(event.target.value),
        onKeyDown: event => { if (event.key === 'Enter' && !event.nativeEvent?.isComposing) { event.preventDefault(); addDirectories(); } } }),
      h(ui.Button, { type: 'button', variant: 'outline', disabled: disabled || !directoryDraft.trim(), onClick: addDirectories }, t('session.setup.directoriesAdd'))),
    h('span', { className: 'rssh-session-setup-note' }, t('session.setup.directoriesHint'))));
  if (features.mcp) advancedFields.push(h('div', { className: 'rssh-session-setup-field', key: 'mcp' },
    h('div', { className: 'rssh-session-setup-fieldHead' },
      h('label', { className: 'rssh-session-setup-field-label', htmlFor: 'rssh-session-mcp-servers' }, t('session.setup.mcpField')),
      h(ui.Button, { type: 'button', variant: 'ghost', size: 'sm', className: 'rssh-session-setup-fieldAction', disabled: disabled || !form.mcpServersText.trim(), onClick: formatMcp }, t('session.setup.mcpFormat'))),
    h('textarea', { id: 'rssh-session-mcp-servers', className: 'rssh-session-setup-textarea rssh-session-setup-code', rows: 5, value: form.mcpServersText, disabled,
      placeholder: t('session.setup.mcpPlaceholder'), onChange: event => change('mcpServersText', event.target.value) }),
    h('span', { className: 'rssh-session-setup-note' }, showMcpV1Hint ? t('session.setup.mcpV1Hint') : t('session.setup.mcpHint'))));
  if (features.resume || features.list) advancedFields.push(h('div', { className: 'rssh-session-setup-field', key: 'resume' },
    h('label', { className: 'rssh-session-setup-field-label', htmlFor: 'rssh-session-resume-id' }, t('session.setup.resumeField')),
    h('div', { className: 'rssh-session-setup-inline' },
      h('input', { id: 'rssh-session-resume-id', className: 'rssh-session-setup-input', type: 'text', value: form.resumeSessionId, disabled,
        onChange: event => change('resumeSessionId', event.target.value),
        onKeyDown: event => { if (event.key === 'Enter') event.preventDefault(); } }),
      form.resumeSessionId ? h('button', { type: 'button', className: 'rssh-session-setup-clear', disabled, onClick: () => change('resumeSessionId', '') }, t('session.setup.resumeClear')) : null),
    features.list ? h('div', { className: 'rssh-session-setup-resumePick' },
      h(ui.Button, { type: 'button', variant: 'ghost', size: 'sm', disabled, onClick: pickRemote }, h(NativeIcon, { name: 'queue-outline', size: 14 }), t('session.setup.resumePick'))) : null,
    h('span', { className: 'rssh-session-setup-note' }, t('session.setup.resumeHint'))));
  const advancedNotice = !preview.loading && preview.reason !== 'none' && !preview.supported
    ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t(preview.reason === 'acp_v1' ? 'session.setup.v1Preview' : 'session.setup.previewUnavailable')) : null;
  const advancedNone = !preview.loading && advancedFields.length === 0
    ? h('div', { className: 'rssh-session-setup-note' }, t('session.setup.advancedNone')) : null;

  return h('section', { className: 'rssh-session-setup', 'aria-label': t('session.setup.title') },
    h('style', null, formCss + css),
    h('form', { className: 'rssh-flow rssh-session-setup-form', onSubmit: submit, 'aria-busy': status.busy },
      h('div', { className: 'rssh-session-setup-hero' },
        h('h2', null, t('session.setup.title')),
        h('p', { className: 'rssh-flow-muted' }, t('session.setup.description'))),
      h('div', { className: 'rssh-session-setup-panel' },
        h('div', { className: 'rssh-session-setup-workspace', title: backend.workspace.remotePath, 'aria-label': `${t('session.setup.workspace')}: ${backend.workspace.remotePath}` },
          h(NativeIcon, { name: 'folder', size: 16 }),
          h('span', { className: 'rssh-session-setup-workspace-path', dir: 'ltr' }, backend.workspace.remotePath)),
        h('div', { className: 'rssh-session-setup-chips' },
          backend.hostRuntime ? h('div', { className: 'rssh-session-setup-field' },
            h('span', { className: 'rssh-session-setup-field-label' }, t('session.setup.runtimeHostField')),
            h(Select, { label: t('session.setup.runtimeHostField'), value: form.runtimeProfileId, disabled: disabled || !runtimeProfiles.length, align: 'start',
              options: runtimeProfiles.map(profile => ({ id: profile.id, label: profile.name || `${profile.user}@${profile.host}` })), onChange: value => change('runtimeProfileId', value) }),
            runtimeProfilesError ? h('span', { className: 'rssh-session-setup-note', role: 'alert' }, runtimeProfilesError) : h('span', { className: 'rssh-session-setup-note' }, t('session.setup.runtimeHostHint'))) : null,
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
        previewFields,
        preview.loading ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t('session.setup.previewLoading')) : null,
        form.type && !preview.loading && !preview.supported && preview.reason !== 'none'
          ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t(preview.reason === 'acp_v1' ? 'session.setup.v1Preview' : 'session.setup.previewUnavailable')) : null,
        form.type ? h('button', { type: 'button', className: 'rssh-session-setup-advanced', disabled, 'data-configured': advancedCount > 0,
          'aria-haspopup': 'dialog', 'aria-expanded': advancedOpen, onClick: () => setAdvancedOpen(true) },
          h(NativeIcon, { name: 'settings-outline', size: 16 }),
          h('span', { className: 'rssh-session-setup-advancedTitle' }, t('session.setup.advanced')),
          h('span', { className: 'rssh-session-setup-advancedSummary' }, advancedSummary),
          h(NativeIcon, { name: 'chevron-right', size: 14 })) : null,
        backend.archived ? h('div', { role: 'status', className: 'rssh-flow-warning' }, t('session.setup.archived')) : null,
        errorBlock,
        h('div', { className: 'rssh-session-setup-actions' },
          form.type && selectionSummary ? h('span', { className: 'rssh-session-setup-summary', title: selectionSummary }, selectionSummary) : null,
          h(ui.Button, { type: 'submit', variant: 'primary', loading: status.busy,
            disabled: disabled || !form.type || invalidPermission || form.permission === 'bypass' && !form.confirmBypass || (backend.hostRuntime && !form.runtimeProfileId) }, t('session.setup.start')))),
      h(ui.Modal, { open: advancedOpen, onClose: () => setAdvancedOpen(false),
        className: 'rssh-session-setup-advancedDialog',
        title: t('session.setup.advanced'), description: t('session.setup.advancedHint'), closeLabel: t('rssh.flow.close'),
        footer: h(React.Fragment, null,
          h(ui.Button, { type: 'button', variant: 'ghost', disabled: status.busy || advancedCount === 0, onClick: resetAdvanced }, t('session.setup.advancedReset')),
          h(ui.Button, { type: 'button', variant: 'primary', onClick: () => setAdvancedOpen(false) }, t('session.setup.advancedDone'))) },
        h('div', { className: 'rssh-session-setup-advancedBody', ref: advancedBodyRef },
          errorBlock,
          preview.loading ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t('session.setup.previewLoading')) : null,
          advancedNotice,
          advancedNone,
          form.type ? h('div', { className: 'rssh-session-setup-tools' },
            h('div', { className: 'rssh-session-setup-secondary' },
              h(ui.Button, { type: 'button', size: 'sm', variant: 'ghost', className: 'rssh-session-setup-secondaryButton', disabled,
                'aria-expanded': remote.open, onClick: toggleRemote },
                h(NativeIcon, { name: 'queue-outline', size: 14 }), t('session.setup.remoteSessions')),
              (features.providers || features.authStatus || features.quota)
                ? h(ui.Button, { type: 'button', size: 'sm', variant: 'ghost', className: 'rssh-session-setup-secondaryButton', disabled,
                  'aria-expanded': agentStatus.open, onClick: toggleAgentStatus },
                  h(NativeIcon, { name: 'usage', size: 14 }), t('session.setup.agentStatus')) : null)) : null,
          form.type && remote.open ? h('div', { className: 'rssh-session-setup-remote' },
            h('div', { className: 'rssh-session-setup-remoteList' },
              remote.loading ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t('session.setup.remoteLoading')) : null,
              remote.error ? h('div', { role: 'alert', className: 'rssh-flow-error' }, remoteErrorText(remote.error)) : null,
              !remote.loading && !remote.error && !remote.supported ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t('session.setup.remoteUnsupported')) : null,
              !remote.loading && !remote.error && remote.supported && remote.sessions.length === 0 ? h('div', { className: 'rssh-session-setup-note' }, t('session.setup.remoteEmpty')) : null,
              remote.sessions.map(session => h('div', { className: 'rssh-session-setup-remoteRow', key: session.sessionId },
                h('span', { className: 'rssh-session-setup-remoteTitle', title: String(session.sessionId) }, String(session.title || session.sessionId)),
                h('span', { className: 'rssh-session-setup-remoteMeta' }, [session.cwd, session.updatedAt].filter(Boolean).join(' · ')),
                h('div', { className: 'rssh-session-setup-remoteActions' },
                  features.resume ? h('button', { type: 'button', className: 'rssh-session-setup-remoteAction', disabled, onClick: () => openRemote(session) }, t('session.setup.remoteOpen')) : null,
                  features.status ? h('button', { type: 'button', className: 'rssh-session-setup-remoteAction', disabled: disabled || remote.loading || sessionStatuses[session.sessionId]?.loading, onClick: () => querySessionStatus(session) }, t('session.setup.remoteStatus')) : null,
                  features.delete ? h('button', { type: 'button', className: 'rssh-session-setup-remoteDelete', disabled: disabled || remote.loading, onClick: () => deleteRemote(session) },
                    remote.pendingDelete === session.sessionId ? t('session.setup.remoteConfirmDelete') : t('session.setup.remoteDelete')) : null),
                sessionStatuses[session.sessionId] ? h('span', { className: 'rssh-session-setup-remoteStatus', role: 'status' }, sessionStatusText(sessionStatuses[session.sessionId])) : null)),
              remote.live ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t('session.setup.remoteLive')) : null,
              remote.liveError ? h('div', { className: 'rssh-session-setup-note', role: 'alert' }, t('session.setup.remoteLiveError')) : null,
              remote.nextCursor && remote.supported ? h('button', { type: 'button', className: 'rssh-session-setup-remoteMore', disabled: disabled || remote.loading, onClick: loadMoreRemote }, t('session.setup.remoteMore')) : null)) : null,
          form.type && agentStatus.open && (features.providers || features.authStatus || features.quota) ? h('div', { className: 'rssh-session-setup-agentStatusBox' },
            agentStatus.loading ? h('div', { className: 'rssh-session-setup-note', role: 'status' }, t('session.setup.agentStatusLoading'))
              : agentStatus.error ? h('div', { role: 'alert', className: 'rssh-flow-error' }, formatError(agentStatus.error))
                : agentStatus.result ? h(React.Fragment, null, agentStatusRows(agentStatus.result),
                  agentStatus.liveError ? h('div', { className: 'rssh-session-setup-note', role: 'alert' }, t('session.setup.agentStatusLiveError')) : null) : null) : null,
          ...advancedFields)),
      h(ui.Modal, { open: confirmation, onClose: cancelConfirmation,
        title: t('session.setup.riskTitle', { mode: t(permissionMessageKey(form.type, 'bypass')) }),
        description: t('rssh.flow.bypassWarning'), closeLabel: t('rssh.flow.close'),
        footer: h(React.Fragment, null,
          h(ui.Button, { type: 'button', variant: 'ghost', disabled: status.busy, onClick: cancelConfirmation }, t('rssh.flow.cancel')),
          h(ui.Button, { type: 'button', variant: 'primary', disabled: !acknowledged || status.busy, onClick: confirmRisk }, t('session.setup.confirmRisk'))) },
        h(ui.Checkbox, { checked: acknowledged, disabled: status.busy, onChange: setAcknowledged,
          label: t('session.setup.riskAcknowledge', { mode: t(permissionMessageKey(form.type, 'bypass')) }) }))));
}
