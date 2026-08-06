import test from 'node:test';
import assert from 'node:assert/strict';
import { VoxAccessTokenHolder } from '../src/voice-input/accessToken.js';
import { parseHostToVoiceInput, VOICE_INPUT_PROTOCOL_VERSION } from '../src/voice-input/protocol.js';

test('Voice Input Host auth token is generation-aware, bounded, and clearable',()=>{
  assert.ok(Number.isSafeInteger(VOICE_INPUT_PROTOCOL_VERSION) && VOICE_INPUT_PROTOCOL_VERSION > 0);
  const holder=new VoxAccessTokenHolder();
  const now=Math.floor(Date.now()/1000);
  holder.update('new',now+300,8);
  holder.update('stale',now+300,7);
  assert.equal(holder.get(120)?.token,'new');
  assert.equal(holder.get(400),null);
  holder.clear();
  assert.equal(holder.get(0),null);
});

test('concurrent token callers wait for a newer adequate generation',async()=>{
  const requests:number[]=[];const holder=new VoxAccessTokenHolder((min)=>requests.push(min));
  const first=holder.require(120,1000);const second=holder.require(120,1000);
  assert.deepEqual(requests,[120,120]);
  holder.update('fresh',Math.floor(Date.now()/1000)+300,2);
  assert.deepEqual((await Promise.all([first,second])).map(v=>v.token),['fresh','fresh']);
});

test('auth protocol validates bounded credentials',()=>{
  assert.deepEqual(parseHostToVoiceInput({t:'auth_session',access_token:'fake',expires_at:42,generation:1}),{t:'auth_session',access_token:'fake',expires_at:42,generation:1});
  assert.equal(parseHostToVoiceInput({t:'auth_session',access_token:'x'.repeat(9000),expires_at:42,generation:1}),null);
});
