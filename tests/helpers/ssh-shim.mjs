import { spawn } from 'node:child_process';

// Plays ssh and sshd around a remote program, on this machine, for tests of file transfers. The program's standard
// streams are pipes this process holds: when the Host kills it — as it kills ssh — the program sees its input end, which
// is what it sees when a connection is lost. `DSH_TEST_FAULT` makes it misbehave on purpose: `corrupt-down` changes a bit
// of every chunk sent to the Host and `corrupt-up` a bit of every chunk the Host sends, past the first kibibyte (the
// remote program's first line stays readable); `die-down` and `die-up` kill it once a mebibyte has passed;
// `stall-down` passes the first chunk on and holds back all the rest; `slow-down` passes one chunk on every 100 ms.
export const SHIM = `const {spawn}=require('node:child_process');const {Transform,Writable}=require('node:stream');
const child=spawn('/bin/sh',['-c',process.argv[1]],{stdio:['pipe','pipe','inherit']});
const fault=process.env.DSH_TEST_FAULT||'';let seen=0;
const through=change=>new Transform({transform(chunk,_encoding,next){next(null,change(Buffer.from(chunk)));}});
const changed=b=>{seen+=b.length;if(seen>1024)b[b.length>>1]^=1;return b;};
const dying=b=>{seen+=b.length;if(seen>1048576)process.kill(process.pid,'SIGKILL');return b;};
let out=child.stdout;
if(fault==='corrupt-down')out=out.pipe(through(changed));
if(fault==='die-down')out=out.pipe(through(dying));
if(fault==='stall-down')out=out.pipe(new Transform({transform(chunk,_encoding,next){if(seen++===0)next(null,chunk);}}));
if(fault==='slow-down')out=out.pipe(new Transform({transform(chunk,_encoding,next){setTimeout(()=>next(null,chunk),100);}}));
let in_=process.stdin;
if(fault==='corrupt-up')in_=in_.pipe(through(changed));
if(fault==='die-up')in_=in_.pipe(through(dying));
in_.pipe(child.stdin);
// Nothing is dropped on the way out: the program is waited for, and so is the last byte written.
let flushed=false;const sink=new Writable({write(chunk,_encoding,next){process.stdout.write(chunk,next);}});
out.pipe(sink);sink.on('finish',()=>{flushed=true;});
child.on('close',code=>{const wait=()=>flushed?process.exit(code??1):setImmediate(wait);wait();});`;

/** A stand-in for the ssh client the Host spawns: it runs `command` here through the shim. */
export function spawnShim(command, { fault = '', env = process.env } = {}) {
  return spawn(process.execPath, ['-e', SHIM, command], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, DSH_TEST_FAULT: fault } });
}
