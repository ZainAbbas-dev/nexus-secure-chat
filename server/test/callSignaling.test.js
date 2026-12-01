const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const { Server } = require('socket.io');

const room = 'alice@example.test_bob@example.test';
const offer = { type: 'offer', sdp: 'offer SDP' };
const answer = { type: 'answer', sdp: 'answer SDP' };
const candidate = { candidate: 'candidate fixture', sdpMid: '0' };

function event(socket, name) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Missing ${name}`)), 2000);
    socket.once(name, (value) => { clearTimeout(timer); resolve(value); });
  });
}

async function fixture(t, options) {
  const { attachCallSignaling } = require('../callSignaling');
  const { io: connect } = createRequire(require.resolve('../../client/package.json'))('socket.io-client');
  const http = createServer();
  const io = new Server(http);
  io.use((socket, next) => {
    const id = socket.handshake.auth.id;
    socket.data.user = { id, full_name: `User ${id}` };
    next();
  });
  attachCallSignaling(io, { getParticipants: async (requestedRoom) => requestedRoom === room ? [1, 2] : [], ...options });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  const sockets = [];
  t.after(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await io.close();
  });
  return async (id) => {
    const socket = connect(`http://127.0.0.1:${http.address().port}`, { auth: { id }, forceNew: true });
    sockets.push(socket);
    await event(socket, 'connect');
    return socket;
  };
}

function emit(socket, name, data) {
  return socket.timeout(2000).emitWithAck(name, data);
}

test('rings signed-in peers without a joined chat and routes answer and ICE to the accepted tab', async (t) => {
  const connect = await fixture(t);
  const [alice, bob, bobOther] = await Promise.all([connect(1), connect(2), connect(2)]);
  const callId = randomUUID();
  const ringing = event(bob, 'incoming_call');
  const secondTab = event(bobOther, 'incoming_call');
  assert.deepEqual(await emit(alice, 'call_user', { callId, room, offer, type: 'video' }), { ok: true });
  assert.deepEqual(await ringing, { callId, room, offer, type: 'video', from: 'User 1' });
  assert.equal((await secondTab).callId, callId);

  const accepted = event(alice, 'call_accepted');
  const dismiss = event(bobOther, 'call_ended');
  assert.deepEqual(await emit(bob, 'answer_call', { callId, answer }), { ok: true });
  assert.deepEqual(await accepted, { callId, answer });
  assert.equal((await dismiss).callId, callId);
  assert.equal((await emit(bobOther, 'answer_call', { callId, answer })).ok, false);

  const ice = event(bob, 'receive_ice_candidate');
  assert.deepEqual(await emit(alice, 'ice_candidate', { callId, candidate }), { ok: true });
  assert.deepEqual(await ice, { callId, candidate });
  const end = event(alice, 'call_ended');
  bob.disconnect();
  assert.equal((await end).callId, callId);
});

test('ends ringing calls on timeout and ignores answers or end events from a previous call', async (t) => {
  const connect = await fixture(t, { ringTimeout: 200 });
  const [alice, bob] = await Promise.all([connect(1), connect(2)]);
  const firstId = randomUUID();
  assert.deepEqual(await emit(alice, 'call_user', { callId: firstId, room, offer, type: 'audio' }), { ok: true });
  assert.deepEqual(await event(alice, 'call_ended'), { callId: firstId, reason: 'timeout' });

  const callId = randomUUID();
  assert.deepEqual(await emit(alice, 'call_user', { callId, room, offer, type: 'audio' }), { ok: true });
  assert.equal((await emit(bob, 'answer_call', { callId: firstId, answer })).ok, false);
  assert.equal((await emit(bob, 'end_call', { callId: firstId })).ok, false);
  assert.deepEqual(await emit(bob, 'answer_call', { callId, answer }), { ok: true });
  assert.deepEqual(await emit(alice, 'end_call', { callId }), { ok: true });
});
