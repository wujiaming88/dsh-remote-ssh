import { gunzipSync } from 'node:zlib';
import { error, quote } from './ssh.js';

const MAX_NDJSON_BYTES = 32 * 1024 * 1024;
// The response embeds NDJSON in a JSON string. Quotes, backslashes and newlines
// can at most double its ASCII representation; retain a small envelope margin.
const MAX_STDOUT_BYTES = MAX_NDJSON_BYTES * 2 + 1024 * 1024;

/** Read-only remote reader. It never invokes or modifies a Claude/ACP process. */
export const claudeSessionHistoryScript = String.raw`import os,sys,json,stat,base64,gzip

LIMIT=32*1024*1024
MAX_DEPTH=16
MAX_DIRECTORIES=4096
MAX_ENTRIES=65536
MAX_CANDIDATES=64
RETAINED={'user','assistant','system','attachment'}

class Failure(Exception):
 def __init__(self,code,message):
  super().__init__(message); self.code=code

def reject_constant(value):
 raise ValueError('non-finite JSON number')

def same_cwd(value,expected):
 return isinstance(value,str) and bool(expected) and os.path.normpath(value)==os.path.normpath(expected)

def identity(stat_value):
 return (stat_value.st_dev,stat_value.st_ino)

def regular_stat(path):
 try: value=os.stat(path,follow_symlinks=False)
 except OSError as e: raise Failure('remote_history_invalid','Claude session history is unavailable: '+str(e))
 if not stat.S_ISREG(value.st_mode): raise Failure('remote_history_invalid','Claude session history is not a regular file')
 return value

def discover(root,name,expected=''):
 if not os.path.isdir(root) or os.path.islink(root): return []
 if expected:
  slug=''.join(char if char.isalnum() else '-' for char in os.path.normpath(expected))
  direct=os.path.join(root,slug,name)
  if os.path.isfile(direct) and not os.path.islink(direct): return [direct]
 found=[]; pending=[(root,0)]; directories=0; entries=0
 while pending:
  path,depth=pending.pop(); directories+=1
  if directories>MAX_DIRECTORIES: raise Failure('remote_history_ambiguous','Claude project search exceeded its directory bound')
  try:
   with os.scandir(path) as iterator: children=sorted(list(iterator),key=lambda item:item.name)
  except OSError: continue
  for child in children:
   entries+=1
   if entries>MAX_ENTRIES: raise Failure('remote_history_ambiguous','Claude project search exceeded its entry bound')
   try:
    if child.is_dir(follow_symlinks=False):
     if depth<MAX_DEPTH: pending.append((child.path,depth+1))
    elif child.name==name and child.is_file(follow_symlinks=False):
     found.append(child.path)
     if len(found)>MAX_CANDIDATES: raise Failure('remote_history_ambiguous','Too many Claude session history candidates')
   except FileNotFoundError: pass
 return sorted(found)

def omitted(kind):
 return {'type':'omitted','description':('image' if kind=='image' else 'binary')+' content omitted'}

def binary_kind(value):
 if not isinstance(value,dict): return None
 kind=value.get('type')
 if kind=='image': return 'image'
 if kind in {'audio','video','binary','document','file'}: return 'binary'
 source=value.get('source')
 if isinstance(source,dict) and isinstance(source.get('data'),str):
  return 'image' if source.get('type')=='base64' and str(source.get('media_type','')).startswith('image/') else 'binary'
 if isinstance(value.get('blob'),str) or isinstance(value.get('base64'),str): return 'binary'
 return None

def clean_input(value):
 kind=binary_kind(value)
 if kind: return omitted(kind)
 if isinstance(value,list): return [clean_input(item) for item in value]
 if isinstance(value,dict): return {key:clean_input(item) for key,item in value.items()}
 return value

def tool_text(item):
 if isinstance(item,str): return {'type':'text','text':item}
 if not isinstance(item,dict): return None
 kind=binary_kind(item)
 if kind: return omitted(kind)
 if item.get('type')=='text' and isinstance(item.get('text'),str): return {'type':'text','text':item['text']}
 if isinstance(item.get('text'),str): return {'type':'text','text':item['text']}
 return None

def tool_content(value):
 if isinstance(value,str): return value
 if value is None: return ''
 values=value if isinstance(value,list) else [value]
 result=[]
 for item in values:
  converted=tool_text(item)
  if converted is not None: result.append(converted)
 return result

def content_block(value):
 if not isinstance(value,dict): return None
 kind=value.get('type')
 if kind=='text' and isinstance(value.get('text'),str): return {'type':'text','text':value['text']}
 if kind=='thinking' and isinstance(value.get('thinking'),str): return {'type':'thinking','thinking':value['thinking']}
 if kind=='tool_use' and isinstance(value.get('id'),str) and isinstance(value.get('name'),str):
  return {'type':'tool_use','id':value['id'],'name':value['name'],'input':clean_input(value.get('input',{}))}
 if kind=='tool_result' and isinstance(value.get('tool_use_id'),str):
  return {'type':'tool_result','tool_use_id':value['tool_use_id'],'content':tool_content(value.get('content','')),'is_error':value.get('is_error') if isinstance(value.get('is_error'),bool) else False}
 binary=binary_kind(value)
 if binary: return omitted(binary)
 return None

def base_record(raw,role,blocks):
 if not blocks or not isinstance(raw.get('uuid'),str) or not raw['uuid'] or not isinstance(raw.get('timestamp'),str) or not raw['timestamp']: return None
 result={'version':1,'id':raw['uuid'],'role':role,'timestamp':raw['timestamp']}
 turn=raw.get('promptId')
 if turn is None: turn=raw.get('turnAttributionKey')
 if isinstance(turn,(str,int,float)) and not isinstance(turn,bool) and str(turn): result['turnId']=str(turn)
 sidechain=raw.get('isSidechain')
 if not isinstance(sidechain,bool): sidechain=raw.get('sidechain')
 if isinstance(sidechain,bool): result['sidechain']=sidechain
 result['blocks']=blocks
 return result

def system_text(raw):
 for value in (raw.get('content'),raw.get('text'),raw.get('message'),raw.get('error')):
  if isinstance(value,str): return value
  if isinstance(value,dict):
   if isinstance(value.get('message'),str): return value['message']
   if isinstance(value.get('content'),str): return value['content']
 return None

def convert(raw):
 kind=raw.get('type')
 if kind not in RETAINED: return None
 if kind in {'user','assistant'}:
  message=raw.get('message')
  if not isinstance(message,dict): return None
  content=message.get('content')
  values=content if isinstance(content,list) else [{'type':'text','text':content}] if isinstance(content,str) else []
  blocks=[]
  for value in values:
   block=content_block(value)
   if block is not None: blocks.append(block)
  return base_record(raw,kind,blocks)
 if kind=='system':
  if (raw.get('subtype') or raw.get('systemType')) not in {'compact_boundary','api_error'}: return None
  text=system_text(raw)
  return base_record(raw,'system',[{'type':'text','text':text}] if isinstance(text,str) else [])
 attachment=raw.get('attachment')
 rendered=attachment.get('rendered') if isinstance(attachment,dict) else raw.get('rendered')
 return base_record(raw,'attachment',[{'type':'text','text':rendered}] if isinstance(rendered,str) else [])

def snapshot(path,expected_cwd,collect):
 before=regular_stat(path); before_identity=identity(before)
 try: stream=open(path,'rb')
 except OSError as e: raise Failure('remote_history_invalid','Cannot open Claude session history: '+str(e))
 with stream:
  opened=os.fstat(stream.fileno())
  if not stat.S_ISREG(opened.st_mode) or identity(opened)!=before_identity: raise Failure('remote_history_changed','Claude session history changed before it could be read')
  remaining=opened.st_size; offset=0; source_lines=0; records=0; output_bytes=0; output=[]
  expected_identity=False; wrong_identity=False; saw_cwd=False; cwd_match=False
  while remaining>0:
   line=stream.readline(remaining)
   if not line: raise Failure('remote_history_changed','Claude session history was truncated while being read')
   remaining-=len(line)
   if not line.endswith(b'\n'):
    if remaining: raise Failure('remote_history_changed','Claude session history was truncated while being read')
    break
   offset+=len(line); source_lines+=1
   body=line[:-1]
   if body.endswith(b'\r'): body=body[:-1]
   if not body.strip(): continue
   try: raw=json.loads(body.decode('utf-8'),parse_constant=reject_constant)
   except (ValueError,UnicodeError,RecursionError): continue
   if not isinstance(raw,dict): continue
   session_id=raw.get('sessionId')
   if session_id is None: session_id=raw.get('session_id')
   if isinstance(session_id,str) and session_id:
    if session_id==session: expected_identity=True
    elif raw.get('type') in RETAINED: wrong_identity=True
   cwd=raw.get('cwd')
   if isinstance(cwd,str) and cwd:
    saw_cwd=True
    if same_cwd(cwd,expected_cwd): cwd_match=True
   if collect:
    record=convert(raw)
    if record is None: continue
    try: encoded=(json.dumps(record,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n').encode('utf-8')
    except (ValueError,TypeError,RecursionError): raise Failure('remote_history_invalid','Claude session history contains an unsupported message value')
    output_bytes+=len(encoded)
    if output_bytes>LIMIT: raise Failure('remote_history_too_large','Filtered Claude session history exceeds 32 MiB')
    output.append(encoded); records+=1
  try: after=regular_stat(path)
  except Failure: raise Failure('remote_history_changed','Claude session history was replaced while being read')
  if identity(after)!=before_identity or identity(os.fstat(stream.fileno()))!=before_identity:
   raise Failure('remote_history_changed','Claude session history was replaced while being read')
 if collect:
  if wrong_identity or not expected_identity: raise Failure('remote_history_invalid','Claude session history identity does not match the requested Session')
  if expected_cwd and saw_cwd and not cwd_match: raise Failure('remote_history_invalid','Claude session history cwd does not match the remote workspace')
  if not records: raise Failure('remote_history_invalid','Claude session history contains no valid conversation messages')
 return {'path':path,'identity':before_identity,'offset':offset,'sourceLines':source_lines,'records':records,'cwdMatch':cwd_match,'ndjson':b''.join(output).decode('utf-8') if collect else ''}

try:
 if len(sys.argv)!=3: raise Failure('remote_history_invalid','Session id and remote cwd arguments are required')
 session=sys.argv[1]; remote_cwd=sys.argv[2]
 if not session or len(session)>256 or any(char in session for char in ('/','\\','\0','\n','\r')): raise Failure('remote_history_invalid','Invalid Claude Session id')
 config=os.environ.get('CLAUDE_CONFIG_DIR')
 root=os.path.abspath(os.path.expanduser(os.path.join(config,'projects') if config else '~/.claude/projects'))
 candidates=discover(root,session+'.jsonl',remote_cwd)
 if not candidates: raise Failure('remote_history_invalid','Claude session history was not found')
 if len(candidates)==1:
  selected=snapshot(candidates[0],remote_cwd,True)
 else:
  summaries=[snapshot(path,remote_cwd,False) for path in candidates]
  matches=[item for item in summaries if item['cwdMatch']]
  if len(matches)!=1: raise Failure('remote_history_ambiguous','Claude session history could not be uniquely matched to the remote cwd')
  previous=matches[0]; selected=snapshot(previous['path'],remote_cwd,True)
  if selected['identity']!=previous['identity']: raise Failure('remote_history_changed','Claude session history was replaced while being selected')
 result={'ok':True,'sourceKind':'claude-session','sourceSessionId':session,'cut':{'path':selected['path'],'offset':selected['offset']},'encoding':'base64+gzip','ndjson':base64.b64encode(gzip.compress(selected['ndjson'].encode('utf-8'),compresslevel=6,mtime=0)).decode('ascii'),'stats':{'sourceLines':selected['sourceLines'],'records':selected['records']}}
 print(json.dumps(result,ensure_ascii=False,separators=(',',':'),allow_nan=False))
except Failure as e:
 print(json.dumps({'ok':False,'code':e.code,'error':str(e)},ensure_ascii=False,separators=(',',':'))); sys.exit(1)
except Exception as e:
 print(json.dumps({'ok':False,'code':'remote_history_io_error','error':str(e)[:1000]},ensure_ascii=False,separators=(',',':'))); sys.exit(1)
`;

function protocolError(message = 'Remote Claude history returned an invalid response') {
  throw error('remote_protocol_error', message);
}

function remoteFailure(result, parsed) {
  const code = typeof parsed?.code === 'string' && parsed.code ? parsed.code
    : typeof result?.code === 'string' && result.code ? result.code : 'remote_history_failed';
  const message = typeof parsed?.error === 'string' && parsed.error ? parsed.error.slice(0, 2000)
    : typeof result?.error === 'string' && result.error ? result.error.slice(0, 2000)
      : typeof result?.stderr === 'string' && result.stderr ? result.stderr.slice(0, 2000) : 'Remote Claude history read failed';
  throw error(code, message);
}

function binaryKind(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.type === 'image') return 'image';
  if (['audio', 'video', 'binary', 'document', 'file'].includes(value.type)) return 'binary';
  if (value.source && typeof value.source === 'object' && typeof value.source.data === 'string') {
    return value.source.type === 'base64' && String(value.source.media_type || '').startsWith('image/') ? 'image' : 'binary';
  }
  if (typeof value.blob === 'string' || typeof value.base64 === 'string') return 'binary';
  return null;
}

function omitted(kind) {
  return { type: 'omitted', description: `${kind === 'image' ? 'image' : 'binary'} content omitted` };
}

// Tool inputs are JSON, but typed image/resource inputs still need the same
// no-binary guarantee as content blocks. Ordinary scalar/object input is kept.
function cleanInput(value, depth = 0) {
  if (depth > 100) protocolError('Remote Claude tool input is nested too deeply');
  const kind = binaryKind(value);
  if (kind) return omitted(kind);
  if (Array.isArray(value)) return value.map(item => cleanInput(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanInput(item, depth + 1)]));
  }
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  protocolError('Remote Claude tool input contains a non-JSON value');
}

function cleanToolContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) protocolError('Remote Claude tool_result content must be text or content blocks');
  return content.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) protocolError('Invalid remote Claude tool_result content block');
    if (item.type === 'text' && typeof item.text === 'string') return { type: 'text', text: item.text };
    if (item.type === 'omitted' && typeof item.description === 'string') return { type: 'omitted', description: item.description };
    protocolError('Invalid remote Claude tool_result content block');
  });
}

function cleanBlock(block) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) protocolError('Invalid remote Claude content block');
  switch (block.type) {
    case 'text':
      if (typeof block.text !== 'string') protocolError('Invalid remote Claude text block');
      return { type: 'text', text: block.text };
    case 'thinking':
      if (typeof block.thinking !== 'string') protocolError('Invalid remote Claude thinking block');
      return { type: 'thinking', thinking: block.thinking };
    case 'omitted':
      if (typeof block.description !== 'string' || !block.description) protocolError('Invalid remote Claude omitted block');
      return { type: 'omitted', description: block.description };
    case 'tool_use':
      if (typeof block.id !== 'string' || !block.id || typeof block.name !== 'string' || !block.name || !Object.hasOwn(block, 'input')) protocolError('Invalid remote Claude tool_use block');
      return { type: 'tool_use', id: block.id, name: block.name, input: cleanInput(block.input) };
    case 'tool_result':
      if (typeof block.tool_use_id !== 'string' || !block.tool_use_id || typeof block.is_error !== 'boolean') protocolError('Invalid remote Claude tool_result block');
      return { type: 'tool_result', tool_use_id: block.tool_use_id, content: cleanToolContent(block.content), is_error: block.is_error };
    default: protocolError('Unsupported remote Claude content block');
  }
}

function cleanRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.version !== 1) protocolError('Invalid remote Claude history record');
  if (typeof record.id !== 'string' || !record.id || typeof record.timestamp !== 'string' || !record.timestamp) protocolError('Remote Claude history record requires uuid and timestamp');
  if (!['user', 'assistant', 'system', 'attachment'].includes(record.role)) protocolError('Invalid remote Claude history role');
  if (!Array.isArray(record.blocks) || !record.blocks.length) protocolError('Remote Claude history record has no content blocks');
  const cleaned = { version: 1, id: record.id, role: record.role, timestamp: record.timestamp };
  if (Object.hasOwn(record, 'turnId')) {
    if (typeof record.turnId !== 'string' || !record.turnId) protocolError('Invalid remote Claude turn id');
    cleaned.turnId = record.turnId;
  }
  if (Object.hasOwn(record, 'sidechain')) {
    if (typeof record.sidechain !== 'boolean') protocolError('Invalid remote Claude sidechain flag');
    cleaned.sidechain = record.sidechain;
  }
  cleaned.blocks = record.blocks.map(cleanBlock);
  return cleaned;
}

/** Validate both the SSH envelope and every remotely supplied NDJSON record. */
export function parseClaudeSessionHistoryResult(result) {
  const stdout = typeof result?.stdout === 'string' ? result.stdout : '';
  if (Buffer.byteLength(stdout) > MAX_STDOUT_BYTES) throw error('remote_history_too_large', 'Remote Claude history response exceeds its bounded transport limit');
  let parsed;
  try { parsed = JSON.parse(stdout.trim()); } catch {
    if (result?.ok === false) remoteFailure(result);
    protocolError('Remote Claude history did not return valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.ok !== 'boolean') {
    if (result?.ok === false) remoteFailure(result, parsed);
    protocolError();
  }
  if (!parsed.ok || result?.ok === false) remoteFailure(result, parsed);
  if (parsed.sourceKind !== 'claude-session' || typeof parsed.sourceSessionId !== 'string' || !parsed.sourceSessionId) protocolError('Invalid remote Claude history source identity');
  if (!parsed.cut || typeof parsed.cut !== 'object' || typeof parsed.cut.path !== 'string' || !parsed.cut.path || parsed.cut.path.includes('\0') ||
      !Number.isSafeInteger(parsed.cut.offset) || parsed.cut.offset < 0) protocolError('Invalid remote Claude history cut');
  if (typeof parsed.ndjson !== 'string') protocolError('Remote Claude history NDJSON must be a string');
  let ndjson = parsed.ndjson;
  if (parsed.encoding !== undefined) {
    if (parsed.encoding !== 'base64+gzip' || !/^[A-Za-z0-9+/]*={0,2}$/.test(ndjson) || ndjson.length > MAX_STDOUT_BYTES) protocolError();
    try {
      const compressed = Buffer.from(ndjson, 'base64'), decoded = gunzipSync(compressed, { maxOutputLength: MAX_NDJSON_BYTES + 1 });
      if (decoded.length > MAX_NDJSON_BYTES) throw error('remote_history_too_large', 'Filtered Claude history exceeds 32 MiB');
      ndjson = new TextDecoder('utf-8', { fatal: true }).decode(decoded);
    } catch (e) { if (e.code === 'remote_history_too_large') throw e; protocolError('Remote Claude history compression is invalid'); }
  }
  if (Buffer.byteLength(ndjson) > MAX_NDJSON_BYTES) throw error('remote_history_too_large', 'Filtered Claude session history exceeds 32 MiB');
  if (!parsed.stats || typeof parsed.stats !== 'object' || !Number.isSafeInteger(parsed.stats.sourceLines) || parsed.stats.sourceLines < 0 ||
      !Number.isSafeInteger(parsed.stats.records) || parsed.stats.records <= 0 || parsed.stats.records > parsed.stats.sourceLines) protocolError('Invalid remote Claude history statistics');
  const lines = ndjson.split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length || lines.length !== parsed.stats.records) protocolError('Remote Claude history record count does not match its NDJSON');
  let records;
  try {
    records = lines.map(line => {
      if (!line) protocolError('Remote Claude history contains an empty NDJSON line');
      let value;
      try { value = JSON.parse(line); } catch { protocolError('Remote Claude history contains invalid NDJSON'); }
      return cleanRecord(value);
    });
  } catch (cause) {
    if (cause?.code) throw cause;
    protocolError('Remote Claude history record could not be validated');
  }
  const validatedNdjson = records.map(record => JSON.stringify(record)).join('\n') + '\n';
  if (Buffer.byteLength(validatedNdjson) > MAX_NDJSON_BYTES) throw error('remote_history_too_large', 'Validated Claude session history exceeds 32 MiB');
  return {
    ok: true,
    sourceKind: 'claude-session',
    sourceSessionId: parsed.sourceSessionId,
    cut: { path: parsed.cut.path, offset: parsed.cut.offset },
    ndjson: validatedNdjson,
    stats: { sourceLines: parsed.stats.sourceLines, records: records.length },
  };
}

export async function readClaudeSessionHistory({ ssh, profile, agentSessionId, remoteCwd = '', signal }) {
  if (typeof ssh?.run !== 'function') throw error('ssh_required', 'An SSH executor is required');
  if (typeof agentSessionId !== 'string' || !agentSessionId || agentSessionId.length > 256 || /[/\\\0\r\n]/.test(agentSessionId)) {
    throw error('remote_history_invalid', 'A valid Claude Session id is required');
  }
  if (typeof remoteCwd !== 'string' || remoteCwd.includes('\0')) throw error('remote_history_invalid', 'Remote cwd must be a valid path string');
  const missing = JSON.stringify({ ok: false, code: 'remote_python_missing', error: 'Remote Python 3 is required to read Claude session history' });
  const command = "command -v python3 >/dev/null 2>&1 || { printf '%s\\n' " + quote(missing) + "; exit 127; }; python3 -c " +
    quote(claudeSessionHistoryScript) + ' ' + quote(agentSessionId) + ' ' + quote(remoteCwd);
  const result = await ssh.run(profile, command, { signal, timeoutMs: 120000, maxBytes: MAX_STDOUT_BYTES });
  const parsed = parseClaudeSessionHistoryResult(result);
  if (parsed.sourceSessionId !== agentSessionId) throw error('remote_history_invalid', 'Remote Claude history returned a different Session identity');
  return parsed;
}
