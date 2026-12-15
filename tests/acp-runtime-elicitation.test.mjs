import test from 'node:test'
import assert from 'node:assert/strict'
import { AcpSession, ACP_CLIENT_CAPABILITIES, elicitationSchemaSupport, validateElicitationContent, journalElicitationContent } from '../lib/acp.js'

const schema={type:'object',properties:{choice:{type:'string',oneOf:[{const:'yes',title:'Yes'},{const:'no',title:'No'}]},count:{type:'integer',minimum:1,maximum:3},enabled:{type:'boolean'},tags:{type:'array',items:{type:'string',enum:['a','b']},minItems:1,maxItems:2}},required:['choice','count','enabled']}
const session=()=>new AcpSession({id:'test',agent:'claude',runtimeTransport:'remote',sessionId:'remote'})

test('form capability is advertised but URL is not',()=>{
  assert.deepEqual(ACP_CLIENT_CAPABILITIES.elicitation,{form:{}})
  assert.equal(elicitationSchemaSupport(schema),null)
})

test('elicitation waits for user, validates the answer and journals it without password fields',async()=>{
  const s=session();s.permissionMode='bypass'
  const pending=s.handleElicitationRequest({mode:'form',sessionId:'child',toolCallId:'ask',message:'Choose',requestedSchema:schema},42)
  assert.equal(s.pendingElicitations.size,1)
  assert.equal(s.state().pendingElicitations[0].requestId,'42')
  const event=s.bufferedEvents().find(event=>event.type==='elicitation')
  assert.equal(event.sessionId,'child');assert.equal(event.rootSessionId,'remote');assert.equal(event.toolCallId,'ask')
  await assert.rejects(s.elicitation({requestId:'42',action:'accept',content:{choice:'other',count:2,enabled:true}}),{code:'invalid_elicitation_content'})
  assert.equal(s.pendingElicitations.size,1)
  const content={choice:'yes',count:2,enabled:false,tags:['a']}
  assert.deepEqual(await s.elicitation({requestId:'42',action:'accept',content}),{ok:true,requestId:'42',action:'accept'})
  assert.deepEqual(await pending,{action:'accept',content})
  const resolved=s.bufferedEvents().find(event=>event.type==='elicitation_resolved')
  // Since 3.0.0-rc.151 (the owner's decision of 2026-12-14) the journal keeps the accepted answer's fields, so the page can draw the
  // answer's bubble again after a reload; until then the event carried the action alone.
  assert.equal(resolved.action,'accept');assert.deepEqual(resolved.content,content)
  assert.equal(s.pendingElicitations.size,0)
  // A declined or cancelled answer is not written: the event says what was done and nothing more.
  for(const action of ['decline','cancel']){
    const other=session();other.handleElicitationRequest({mode:'form',message:'Choose',requestedSchema:schema},'r-'+action)
    await other.elicitation({requestId:'r-'+action,action,content})
    const event=other.bufferedEvents().find(event=>event.type==='elicitation_resolved'&&event.requestId==='r-'+action)
    assert.equal(event.action,action);assert.equal(Object.hasOwn(event,'content'),false,action+' carries no content')
  }
})

test('the journal never keeps a password field, nor a field whose type is unknown: what cannot be told from a secret is not written',()=>{
  const form={type:'object',properties:{user:{type:'string',title:'User'},secret:{type:'string',format:'password'},count:{type:'integer'},flags:{type:'array',items:{type:'string',enum:['a','b']}},
    odd:{},nested:{type:'object'},loose:{type:'string'}},required:['user']}
  const content={user:'ada',secret:'hunter2',count:3,flags:['a','b'],odd:'x',nested:{secret:'hunter2'},loose:'kept'}
  // Kept by the schema's word: a string, an integer, a string array. Never a password, whatever its value; never a field with no type or one
  // the Host does not support, even when its value is plain. The Agent still received the whole answer.
  assert.deepEqual(journalElicitationContent(form,content),{user:'ada',count:3,flags:['a','b'],loose:'kept'})
  assert.doesNotMatch(JSON.stringify(journalElicitationContent(form,content)),/hunter2/)
  assert.equal(journalElicitationContent(form,{secret:'hunter2'}),undefined,'a password alone leaves no record at all')
  assert.equal(journalElicitationContent(form,null),undefined);assert.equal(journalElicitationContent(null,{a:'b'}),undefined)
  assert.deepEqual(journalElicitationContent({type:'object',properties:{flags:{type:'array',items:{type:'string'}}}}, {flags:['a',1,null,{secret:'hunter2'}]}),{flags:['a']},'only strings of an array')
  assert.deepEqual(journalElicitationContent({type:'object',properties:{n:{type:'number'}}},{n:'not-a-number'}),{n:'not-a-number'},'a scalar is copied as validated; the value\u2019s kind was the Host\u2019s to check')
  assert.equal(journalElicitationContent({type:'object',properties:{n:{type:'number'}}},{n:{secret:'hunter2'}}),undefined,'an object where a scalar was asked is not written')
  // The emit path: a pending form whose schema holds a password field is resolved with a plaintext password, and the recorded event has none.
  const s=session();s.permissionMode='bypass'
  s.handleElicitationRequest({mode:'form',message:'Sign in',requestedSchema:{type:'object',properties:{user:{type:'string'}}}},'pw')
  const entry=s.pendingElicitations.get('pw');entry.schema=form
  assert.equal(s._resolveElicitation('pw',{action:'accept',content}),true)
  const recorded=s.bufferedEvents().filter(event=>event.type==='elicitation_resolved')
  assert.equal(recorded.length,1);assert.equal(recorded[0].action,'accept');assert.deepEqual(recorded[0].content,{user:'ada',count:3,flags:['a','b'],loose:'kept'})
  assert.doesNotMatch(JSON.stringify(s.bufferedEvents()),/hunter2/,'no plaintext password anywhere in the journal\u2019s events')
})

test('required, primitive types, enum, multi-select and ranges are enforced',()=>{
  for(const content of [{},{choice:'yes',count:2.5,enabled:true},{choice:'yes',count:4,enabled:true},{choice:'yes',count:2,enabled:'true'},{choice:'yes',count:2,enabled:true,tags:['z']},{choice:'yes',count:2,enabled:true,tags:['a','a']},{choice:'yes',count:2,enabled:true,unexpected:'no'}]) {
    assert.throws(()=>validateElicitationContent(schema,content),{code:'invalid_elicitation_content'})
  }
})

test('unsupported schema and URL are explicitly declined, never opened or approved',async()=>{
  for(const params of [{mode:'url',url:'https://example.invalid/authorize',elicitationId:'url',message:'Open URL'},{mode:'form',message:'Nested',requestedSchema:{type:'object',properties:{nested:{type:'object'}}}},{mode:'form',message:'Regex',requestedSchema:{type:'object',properties:{text:{type:'string',pattern:'.*'}}}}]){
    const s=session();const response=await s.handleElicitationRequest(params,'unsupported')
    assert.deepEqual(response,{action:'decline'});assert.equal(s.pendingElicitations.size,0)
    assert.equal(s.bufferedEvents().find(event=>event.type==='elicitation').supported,false)
    assert.equal(s.bufferedEvents().find(event=>event.type==='elicitation_resolved').action,'decline')
  }
})

test('cancel, dispose and request abort settle forms and clear pending state',async()=>{
  for(const action of ['cancel','dispose','abort']){
    const s=session(),abort=new AbortController()
    const pending=s.handleElicitationRequest({mode:'form',message:'Question',requestedSchema:{type:'object',properties:{text:{type:'string'}}}},action,abort.signal)
    if(action==='abort')abort.abort();else await s[action]()
    assert.deepEqual(await pending,{action:'cancel'});assert.equal(s.pendingElicitations.size,0)
    assert.equal(s.bufferedEvents().filter(event=>event.type==='elicitation_resolved').length,1)
  }
})
