import test from 'node:test';
import assert from 'node:assert/strict';
import { hostMetricsCommand, parseHostMetrics, createHostMetrics } from '../lib/host-metrics.js';
import { quotePath } from '../lib/ssh.js';
import { spawnSync } from 'node:child_process';

const code = expected => error => error?.code === expected;
const LINUX = ['cpu_percent=7', 'cpu_cores=8', 'memory_percent=38', 'memory_total_bytes=17179869184', 'memory_used_bytes=6528350208',
  'disk_percent=61', 'disk_total_bytes=536870912000', 'disk_avail_bytes=209379614720'].join('\n') + '\n';

const HOST = { id: 'p1', name: 'box', host: '10.0.0.5', user: 'me', authMethod: 'kerberos' };
// What `sessionBackend` answers for a remote Session: `cwd` is the directory's mirror on this machine, `remoteCwd` its path on the host.
const MIRROR = '/Users/me/.dsh/workspaces/w1';
function fixture({ stdout = LINUX, fail = null, warn, latencyMs = 17, latencyFail = false, session = { remote: true, workspace: { profileId: 'p1' }, cwd: MIRROR, remoteCwd: '/remote/proj' } } = {}) {
  const runs = [];
  let now = 0;
  const ssh = { async run(profile, command, options) {
    runs.push({ profile, command, options });
    if (fail) return fail;
    if (command === ':') {
      if (latencyFail) return { ok: false, exitCode: 255, stdout: '', stderr: 'probe refused', code: 'ssh_connection_failed', error: 'probe refused' };
      now += latencyMs;
      return { ok: true, exitCode: 0, stdout: '' };
    }
    return { ok: true, exitCode: 0, stdout };
  } };
  const metrics = createHostMetrics({ ssh, profiles: () => [HOST], resolveSession: async () => session, now: () => now, cacheMs: 4000, warn });
  return { metrics, runs, setNow: value => { now = value; } };
}

test('the command reads the processor twice a moment apart, the memory and the disk of the session directory, in one piece of shell', () => {
  const command = hostMetricsCommand("/home/me/it's here");
  assert.equal(command.split('\n')[0], 'P=' + quotePath("/home/me/it's here"), 'the directory is quoted for the shell, as every other remote path is');
  assert.ok(command.indexOf('sleep 0.4') < command.indexOf('cpu_percent='), 'the second reading of the processor comes after the pause');
  assert.ok(command.includes('cpu_percent=$(awk'), 'the processor\'s use is worked out on the host, from the two readings');
  assert.ok(command.includes('/proc/meminfo') && command.includes('df -Pk "$P"'));
});

test('what the command printed becomes three parts, and a part that is not there, or is not a number, or is not possible, is left out — never a zero', () => {
  assert.deepEqual(parseHostMetrics(LINUX), {
    cpu: { percent: 7, cores: 8 }, memory: { percent: 38, usedBytes: 6528350208, totalBytes: 17179869184 },
    disk: { percent: 61, usedBytes: 327491297280, totalBytes: 536870912000, availBytes: 209379614720 } });
  // A host without procfs says nothing of the processor and the memory: the disk alone is shown.
  assert.deepEqual(parseHostMetrics('disk_percent=28\ndisk_total_bytes=100\ndisk_avail_bytes=72\n'), { cpu: null, memory: null, disk: { percent: 28, usedBytes: 28, totalBytes: 100, availBytes: 72 } });
  // A reading the command could not make prints its name with nothing after it.
  assert.deepEqual(parseHostMetrics('cpu_percent=\ncpu_cores=8\nmemory_percent=38\n'), { cpu: null, memory: { percent: 38 }, disk: null });
  // What is not a percentage, or a size, is not one.
  assert.deepEqual(parseHostMetrics('cpu_percent=140\nmemory_percent=-1\ndisk_percent=61\ndisk_total_bytes=-5\ndisk_avail_bytes=1\n'), { cpu: null, memory: null, disk: { percent: 61 } });
  // No cores counted is no count.
  assert.deepEqual(parseHostMetrics('cpu_percent=1\ncpu_cores=0\n'), { cpu: { percent: 1 }, memory: null, disk: null });
  assert.deepEqual(parseHostMetrics(''), { cpu: null, memory: null, disk: null });
  assert.deepEqual(parseHostMetrics(undefined), { cpu: null, memory: null, disk: null });
});

test('a reading is taken once for a host and stands for every Session on it for a while; asked for again at once, one reading answers all', async () => {
  const f = fixture();
  const first = await f.metrics.read('s1');
  assert.deepEqual(first, { cpu: { percent: 7, cores: 8 }, memory: { percent: 38, usedBytes: 6528350208, totalBytes: 17179869184 },
    disk: { percent: 61, usedBytes: 327491297280, totalBytes: 536870912000, availBytes: 209379614720 }, at: 0, latencyMs: 17 }, 'the header reading carries the round trip of its no-op probe');
  assert.equal(f.runs.length, 2, 'one command for the host parts and one no-op probe for the round trip');
  assert.equal(f.runs[1].command, ':', 'the probe sends nothing but a shell no-op');
  assert.ok(f.runs[1].options.timeoutMs <= 5000 && f.runs[1].options.maxBytes <= 1024, 'the probe is bounded tightly');
  await f.metrics.read('s2');
  assert.equal(f.runs.length, 2, 'a Session on the same host, a moment later: the same reading and the same probe');
  f.setNow(4000);
  await f.metrics.read('s1');
  assert.equal(f.runs.length, 4, 'once the reading is older than the cache allows, both are taken again');
  f.setNow(8000);
  const together = await Promise.all([f.metrics.read('s1'), f.metrics.read('s2'), f.metrics.read('s3')]);
  assert.equal(new Set(together.map(value => value.at)).size, 1, 'asked for by three at once: one reading answers all');
  assert.equal(f.runs.length, 6, 'and one probe answers all three too');
  assert.equal(f.runs[0].profile, HOST, 'it is read over the connection of the workspace');
  assert.ok(f.runs[0].command.startsWith("P='/remote/proj'"), 'in the directory of the Session — on the host, not in its mirror on this machine');
  assert.ok(f.runs[0].options.timeoutMs > 1000 && f.runs[0].options.maxBytes <= 64 * 1024, 'bounded in time and in what it may print');
});

test('a reading is for a remote Session with a known connection, and one that fails is not kept', async () => {
  const local = fixture({ session: { remote: false, workspace: null } });
  await assert.rejects(local.metrics.read('s1'), code('not_remote_workspace'));
  assert.equal(local.runs.length, 0, 'nothing is asked of any host');
  const unknown = fixture({ session: { remote: true, workspace: { profileId: 'gone' } } });
  await assert.rejects(unknown.metrics.read('s1'), code('profile_not_found'));

  const failed = fixture({ fail: { ok: false, exitCode: 255, stdout: '', stderr: 'permission denied', code: 'ssh_authentication_failed', error: 'permission denied' } });
  await assert.rejects(failed.metrics.read('s1'), code('ssh_authentication_failed'));
  assert.equal(failed.runs.length, 1);
  await assert.rejects(failed.metrics.read('s1'), code('ssh_authentication_failed'));
  assert.equal(failed.runs.length, 2, 'a reading that failed is not a reading: the next ask tries again');
});

const REMOTE = '/remote/proj';

test('the disk is read from the Session’s directory on the host — never from its mirror on this machine, which the host has never heard of', async () => {
  const f = fixture({ session: { remote: true, workspace: { profileId: 'p1', remotePath: '~/proj' }, cwd: MIRROR, remoteCwd: REMOTE } });
  await f.metrics.read('s1');
  assert.ok(f.runs[0].command.startsWith("P='/remote/proj'"), 'the directory on the host: ' + f.runs[0].command.split('\n')[0]);
  assert.equal(f.runs[0].command.includes(MIRROR), false, 'not the mirror');
  // Without a path of its own, the Session's directory is the workspace's.
  const root = fixture({ session: { remote: true, workspace: { profileId: 'p1', remotePath: '~/proj' }, cwd: MIRROR, remoteCwd: null } });
  await root.metrics.read('s1');
  assert.equal(root.runs[0].command.split('\n')[0], "P=~/'proj'", 'the workspace’s path, quoted for the shell');
});

test('what df said when it could not name the disk comes with the reading — the part itself is still left out — and is written once for a host', async () => {
  const said = [];
  const f = fixture({ stdout: 'cpu_percent=0\nmemory_percent=6\ndisk_error=df: /Users/me/.dsh/workspaces/w1: No such file or directory\n', warn: message => said.push(message) });
  const reading = await f.metrics.read('s1');
  assert.deepEqual(reading, { cpu: { percent: 0 }, memory: { percent: 6 }, disk: null, diskError: 'df: /Users/me/.dsh/workspaces/w1: No such file or directory', at: 0, latencyMs: 17 });
  f.setNow(8000);
  await f.metrics.read('s1');
  assert.deepEqual(said, ['The disk of box could not be read: df: /Users/me/.dsh/workspaces/w1: No such file or directory'], 'said of the host, once for this reason');
  // A reading whose disk was read says nothing of a disk.
  assert.equal('diskError' in await fixture().metrics.read('s1'), false);
});

test('a failed round-trip probe leaves the host reading intact without a latency, and the overview page keeps its single command', async () => {
  const failed = fixture({ latencyFail: true });
  const reading = await failed.metrics.read('s1');
  assert.equal(reading.cpu.percent, 7, 'the host parts are still reported');
  assert.equal('latencyMs' in reading, false, 'a probe that did not answer is not a zero latency');
  assert.equal(failed.runs.length, 2, 'the probe was asked once');

  const overview = fixture();
  const profile = await overview.metrics.readProfile(HOST, '/remote/proj');
  assert.equal(overview.runs.length, 1, 'readProfile, which the overview page uses, stays one command');
  assert.equal('latencyMs' in profile, false, 'and measures no latency there');
  const header = await overview.metrics.read('s1');
  assert.equal(header.latencyMs, 17, 'the header reading on the same host measures it separately');
  assert.equal(overview.runs.length, 2, 'over the reading it already held, without asking for the host parts again');
});

const wrapped = ['Filesystem     1024-blocks      Used Available Capacity Mounted on', '/dev/mapper/vg_data-lv_data', '               1055551200 863411212 138100952      87% /data'].join('\n');
const plain = ['Filesystem     1024-blocks      Used Available Capacity Mounted on', '/dev/vdb         514937088 136156520 352549784      28% /data00'].join('\n');
// The command as a host runs it, with df answering what the test says.
function withDf(prints, { exit = 0, says = '' } = {}) {
  const script = `df() { printf '%s\\n' "$DF_OUTPUT"; ${says ? `printf '%s\\n' "$DF_SAYS" >&2; ` : ''}return ${exit}; }\n${hostMetricsCommand('/srv/app')}`;
  const run = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, DF_OUTPUT: prints, DF_SAYS: says } });
  assert.equal(run.status, 0, run.stderr);
  return parseHostMetrics(run.stdout);
}

test('run by a shell: the disk’s line is found whether df writes the file system’s name on the same line or, as POSIX lets it, on one of its own — and a missing number is never made a zero', () => {
  assert.deepEqual(withDf(plain).disk, { percent: 28, usedBytes: (514937088 - 352549784) * 1024, totalBytes: 514937088 * 1024, availBytes: 352549784 * 1024 });
  // The name alone is on the second line: it is not the file system's numbers.
  assert.deepEqual(withDf(wrapped).disk, { percent: 87, usedBytes: (1055551200 - 138100952) * 1024, totalBytes: 1055551200 * 1024, availBytes: 138100952 * 1024 });
  // What the host of the owner's screenshot printed: the directory it was given is this machine's mirror path, which is not there.
  const missing = withDf(plain.split('\n')[0], { exit: 1, says: 'df: /Users/bytedance/.dsh/profiles/desktop/data/remote-acp/v3/workspaces/832f30ef: No such file or directory' });
  assert.deepEqual(missing, { cpu: missing.cpu, memory: missing.memory, disk: null, diskError: 'df: /Users/bytedance/.dsh/profiles/desktop/data/remote-acp/v3/workspaces/832f30ef: No such file or directory' });
  // Nothing that can be read as a file system is not a disk that is empty.
  assert.equal(withDf('').diskError, 'df printed no file system line');
  assert.equal(withDf('', { exit: 1 }).diskError, 'df exited 1');
  assert.equal(withDf('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/vdb 100 10 90 - /x').disk, null, 'a capacity that is not a percentage');
});
