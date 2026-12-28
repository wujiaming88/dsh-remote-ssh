/**
 * What the remote host of a Session is doing, for that Session's header: its
 * processor, its memory, and the disk its directory is on.
 *
 * One command, over the ssh connection this plugin uses for everything else.
 * It is read only while the Session is looked at — the panel decides that — and
 * no more often than the cache allows, however many ask. A part the host cannot
 * report is left out and never estimated: the processor and the memory are read
 * from procfs, so a host without it reports the disk alone.
 */
import { quotePath } from "./ssh.js";

/** How far apart the processor's counters are read, in seconds: long enough to average over, short enough to wait for. */
export const CPU_SAMPLE_SECONDS = 0.4;

// The disk the directory is on. The file system's line is the first after the header whose capacity is a percentage: with
// its name in front (`blocks used avail capacity mounted`), or — as POSIX lets df write a long file system name on a line
// of its own — without it (`blocks used avail capacity mounted`, one field to the left). A line that is not one (a name
// alone, a number that is missing) is never made into a zero. What df said when it could not name the disk is printed
// after the others, on one line, so that the reason is not thrown away with its part.
const DISK = `{ df -Pk "$P" 2>&1; printf 'df_exit=%s\\n' "$?"; } | awk 'NR > 1 && !found { if ($2 ~ /^[0-9]+$/ && $5 ~ /^[0-9]+%$/) { used = $5; blocks = $2; avail = $4; found = 1 } else if ($1 ~ /^[0-9]+$/ && $4 ~ /^[0-9]+%$/) { used = $4; blocks = $1; avail = $3; found = 1 } if (found) { sub(/%/, "", used); printf "disk_percent=%d\\ndisk_total_bytes=%.0f\\ndisk_avail_bytes=%.0f\\n", used, blocks * 1024, avail * 1024 } } !found && reason == "" && /^df: / { reason = substr($0, 1, 200) } $1 ~ /^df_exit=/ { code = substr($1, 9) } END { if (found) exit; if (reason == "") reason = (code == "" || code == "0") ? "df printed no file system line" : "df exited " code; print "disk_error=" reason }'`;

/** The command, in POSIX sh. Each line it prints is `name=value`; a part it cannot read prints nothing. */
export function hostMetricsCommand(path) {
  return [
    `P=${quotePath(path)}`,
    "if [ -r /proc/stat ]; then",
    "  a=$(head -n 1 /proc/stat)",
    `  sleep ${CPU_SAMPLE_SECONDS}`,
    "  b=$(head -n 1 /proc/stat)",
    // The counters after the name are user nice system idle iowait irq softirq steal …: idle and iowait are the time not worked.
    `  echo "cpu_percent=$(awk -v a="$a" -v b="$b" 'BEGIN { n = split(a, x, " "); split(b, y, " "); total = 0; idle = 0; for (i = 2; i <= n; i++) { d = y[i] - x[i]; total += d; if (i == 5 || i == 6) idle += d } if (total > 0) printf "%.0f", 100 * (total - idle) / total }')"`,
    `  echo "cpu_cores=$(grep -c '^processor' /proc/stat)"`,
    "fi",
    "if [ -r /proc/meminfo ]; then",
    `  awk '/^MemTotal:/ { total = $2 } /^MemAvailable:/ { available = $2 } END { if (total > 0 && available != "") { printf "memory_percent=%.0f\\nmemory_total_bytes=%.0f\\nmemory_used_bytes=%.0f\\n", 100 * (total - available) / total, total * 1024, (total - available) * 1024 } }' /proc/meminfo`,
    "fi",
    DISK,
    "",
  ].join("\n");
}

/**
 * What the command printed. A number that is not there, or is not what its name
 * says (a percentage outside 0–100, a negative size), is left out with its part.
 * When the host could not name the disk, the reason it gave comes with the
 * reading as `diskError`; the part itself is still left out.
 */
export function parseHostMetrics(stdout) {
  const text = String(stdout || "");
  const values = Object.create(null);
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at < 0) continue;
    const name = line.slice(0, at).trim(), raw = line.slice(at + 1).trim(), value = Number(raw);
    // A part the command could not read prints its name with nothing after it: that is not a zero.
    if (name && raw && Number.isFinite(value)) values[name] = value;
  }
  const percent = name => Number.isInteger(values[name]) && values[name] >= 0 && values[name] <= 100 ? values[name] : null;
  const size = name => Number.isFinite(values[name]) && values[name] >= 0 ? values[name] : null;
  const cpuPercent = percent("cpu_percent");
  const memoryPercent = percent("memory_percent"), diskPercent = percent("disk_percent");
  const withSizes = (part, sizes) => Object.keys(sizes).length ? { ...part, ...sizes } : part;
  const diskError = text.split("\n").find(line => line.startsWith("disk_error="))?.slice("disk_error=".length).trim();
  return {
    cpu: cpuPercent === null ? null : withSizes({ percent: cpuPercent }, size("cpu_cores") > 0 ? { cores: values.cpu_cores } : {}),
    memory: memoryPercent === null ? null : withSizes({ percent: memoryPercent },
      size("memory_used_bytes") !== null && size("memory_total_bytes") !== null ? { usedBytes: values.memory_used_bytes, totalBytes: values.memory_total_bytes } : {}),
    disk: diskPercent === null ? null : withSizes({ percent: diskPercent },
      size("disk_total_bytes") !== null && size("disk_avail_bytes") !== null ? { usedBytes: values.disk_total_bytes - values.disk_avail_bytes, totalBytes: values.disk_total_bytes, availBytes: values.disk_avail_bytes } : {}),
    ...(diskError ? { diskError } : {}),
  };
}

const fail = (code, message) => Object.assign(new Error(message), { code });

/**
 * @param ssh             the plugin's ssh executor
 * @param profiles        the saved connections, asked for when one is needed
 * @param resolveSession  what a Session runs on, as `sessionBackend` answers for it
 * @param cacheMs         how long one reading stands for every Session on the same host
 * @param warn            told, once for each reason a host gives, when it could not name its disk
 */
export function createHostMetrics({ ssh, profiles, resolveSession, cacheMs = 4000, timeoutMs = 8000, maxBytes = 64 * 1024, now = Date.now, warn = () => {} }) {
  const cache = new Map(), pending = new Map(), latencyCache = new Map(), latencyPending = new Map(), said = new Set();
  // The Session header's round trip, measured by one no-op command over the same SSH path after the reading's own
  // command has made the connection stand. It is not part of the overview page's one reading (readProfile): a failed
  // probe leaves the reading without a latency and never fails it.
  async function probeLatency(profile, { signal, lane, priority } = {}) {
    if (signal?.aborted) return null;
    const key = String(profile.id), fresh = latencyCache.get(key);
    if (fresh && now() - fresh.at < cacheMs) return fresh.ms;
    if (latencyPending.has(key)) return latencyPending.get(key);
    const task = (async () => {
      const started = now();
      try {
        const result = await ssh.run(profile, ":", { signal, timeoutMs: Math.min(timeoutMs, 5000), maxBytes: 1024, ...(lane ? { lane } : {}), ...(priority ? { priority } : {}) });
        if (!result?.ok) return null;
        const ms = Math.max(0, Math.round(now() - started));
        latencyCache.set(key, { at: started, ms });
        return ms;
      } catch { return null; }
    })().finally(() => latencyPending.delete(key));
    latencyPending.set(key, task);
    return task;
  }
  async function read(sessionId, options = {}) {
    const session = await resolveSession(sessionId);
    if (!session?.remote || !session.workspace) throw fail("not_remote_workspace", "Host metrics are read for a remote Session");
    const profile = (profiles() || []).find(item => item.id === session.workspace.profileId);
    if (!profile) throw fail("profile_not_found", "The connection of this Session's workspace was not found");
    // The disk is the one the Session's directory is on, on the host. `cwd` is that directory's mirror on this machine,
    // which the host has never heard of; `remoteCwd` is its path there.
    const reading = await readProfile(profile, session.remoteCwd || session.workspace.remotePath, options);
    const latencyMs = await probeLatency(profile, options);
    return latencyMs === null ? reading : { ...reading, latencyMs };
  }
  // One reading for one host. `maxAgeMs` is how long a reading already held stands for this ask — a minute for the
  // overview page, which asks no oftener. `lane` and `priority` are the ssh executor's own: the page asks for the
  // background priority of the short-command lane, behind everything else the plugin does on that host.
  async function readProfile(profile, path, { signal, maxAgeMs = cacheMs, lane, priority } = {}) {
    const key = String(profile.id), fresh = cache.get(key);
    if (fresh && now() - fresh.at < maxAgeMs) return fresh.value;
    // Asked for again while one reading is on its way: the same reading answers.
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
      const result = await ssh.run(profile, hostMetricsCommand(path), { signal, timeoutMs, maxBytes, ...(lane ? { lane } : {}), ...(priority ? { priority } : {}) });
      if (!result.ok) throw fail(result.code || "ssh_command_failed", result.error || "SSH command failed");
      const value = { ...parseHostMetrics(result.stdout), at: now() };
      if (value.diskError && !said.has(key + "\n" + value.diskError)) { said.add(key + "\n" + value.diskError); warn(`The disk of ${profile.name} could not be read: ${value.diskError}`); }
      cache.set(key, { at: value.at, value });
      return value;
    })().finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  }
  return { read, readProfile, cached: profileId => cache.get(String(profileId))?.value ?? null };
}
