// What the transport said when the remote Agent's connection ended. The ACP
// SDK, the SSH client and the remote shell all write into the same message;
// the page shows one short explanation and keeps the diagnostic behind
// "View details" instead of turning the transcript into a wall of red text.
const CONNECTION_CLOSED = /ACP connection closed/i;
const NETWORK_FAILURE = /(?:Broken pipe|Can't assign requested address|client_loop: send disconnect|Read from remote host|Connection reset|Connection closed|No route to host|Connection timed out|Operation timed out|Connection refused|Network is unreachable)/i;
const ADAPTER_FAILURE = /(?:ACP adapter 退出|ACP adapter 启动失败|ACP adapter (?:exited|exit)|adapter_exit)/i;

/** `connection` for a lost SSH/ACP connection, `adapter` for an exited Agent process, or null for any other error. */
export function transportFailureKind(text) {
  const value = String(text || '');
  if (CONNECTION_CLOSED.test(value) || NETWORK_FAILURE.test(value)) return 'connection';
  if (ADAPTER_FAILURE.test(value)) return 'adapter';
  return null;
}

function isNoise(line) {
  if (/^bash: cannot set terminal process group\b/.test(line)) return true;
  if (/^bash: no job control in this shell$/.test(line)) return true;
  if (/^bash: .*No such file or directory$/.test(line) && /linuxbrew|brew/.test(line)) return true;
  if (/^\[session\/models\]/.test(line)) return true;
  if (/^\[authStatus\]/.test(line)) return true;
  if (/^\[dsh-acp-runtime\]\s*\{/.test(line)) {
    try {
      const message = JSON.parse(line.slice(line.indexOf('{')));
      if (message?.type === 'ready') return true;
    } catch {}
  }
  return false;
}

/** The useful lines of a transport failure, without shell/startup noise or routine debug output. */
export function transportErrorDetails(text) {
  const value = String(text || '');
  const marker = value.indexOf('| stderr: ');
  const head = marker >= 0 ? value.slice(0, marker).trim() : '';
  const stderr = marker >= 0 ? value.slice(marker + '| stderr: '.length) : value;
  const lines = stderr.split(/\r?\n/).map(line => line.trimEnd()).filter(line => line && !isNoise(line));
  const kept = [...(head ? [head] : []), ...lines];
  return kept.length ? kept.join('\n') : value;
}
