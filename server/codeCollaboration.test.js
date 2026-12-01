const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const { Server } = require('socket.io');

const INITIAL_TEXT = '// Write your code here...';

function waitFor(predicate) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 2000;
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() >= deadline) {
        clearInterval(timer);
        reject(new Error('Timed out waiting for the editor operation'));
      }
    }, 10);
  });
}

function emitWithAck(socket, event, request) {
  return socket.timeout(2000).emitWithAck(event, request);
}

async function createFixture(t) {
  const { attachCodeCollaboration } = require('./codeCollaboration');
  const { CodeSession } = await import('../client/src/pages/ChatDashboard/codeSession.js');
  const { io: connect } = createRequire(require.resolve('../client/package.json'))('socket.io-client');
  const http = createServer();
  const io = new Server(http);
  io.on('connection', (socket) => {
    socket.on('join_room', (room) => socket.join(room));
  });
  attachCodeCollaboration(io);
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));

  const sockets = [];
  t.after(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await io.close();
  });

  async function open(room, { holdSubmit = false, join = true } = {}) {
    const socket = connect(`http://127.0.0.1:${http.address().port}`, { forceNew: true });
    sockets.push(socket);
    const queued = [];
    const session = new CodeSession({
      submit(request) {
        const update = { room, ...request };
        if (holdSubmit) queued.push(update);
        else socket.emit('code_operation', update);
      },
      onText() {},
    });
    socket.on('connect', () => {
      if (join) socket.emit('join_room', room);
    });
    socket.on('disconnect', () => session.disconnect());
    socket.on('code_operation', (update) => {
      if (update.room === room) session.receive(update);
    });
    const sync = async () => {
      if (!socket.connected) await new Promise((resolve) => socket.once('connect', resolve));
      const response = await emitWithAck(socket, 'code_sync', { room, ...session.cursor });
      if (!response.error) session.synchronize(response);
      return response;
    };
    const response = await sync();
    return { session, socket, queued, sync, response };
  }

  return { open };
}

function insert(session, offset, text) {
  session.change([{ rangeOffset: offset, rangeLength: 0, text }]);
}

test('merges concurrent edits, including buffered local typing, and gives late joiners the merged document', async (t) => {
  const fixture = await createFixture(t);
  const alice = await fixture.open('alice_bob');
  const bob = await fixture.open('alice_bob');
  const other = await fixture.open('alice_carol');

  insert(alice.session, 0, 'A');
  insert(alice.session, 1, '+');
  insert(bob.session, INITIAL_TEXT.length, 'B');

  await waitFor(() => alice.session.cursor.revision === 3 && bob.session.cursor.revision === 3);
  assert.equal(alice.session.text, `A+${INITIAL_TEXT}B`);
  assert.equal(bob.session.text, `A+${INITIAL_TEXT}B`);
  assert.equal(other.session.text, INITIAL_TEXT);
  const late = await fixture.open('alice_bob');
  assert.equal(late.session.text, `A+${INITIAL_TEXT}B`);
  assert.equal(late.session.cursor.revision, 3);
});

test('rebases a pending edit over missed revisions and uses server order for same-offset inserts', async (t) => {
  const fixture = await createFixture(t);
  const alice = await fixture.open('alice_bob');
  const bob = await fixture.open('alice_bob', { holdSubmit: true });
  insert(bob.session, 0, 'B');
  const firstSend = bob.queued.shift();
  bob.socket.disconnect();

  insert(alice.session, 0, 'A');
  await waitFor(() => alice.session.cursor.revision === 1);
  bob.socket.connect();
  await bob.sync();
  assert.equal(bob.session.text, `AB${INITIAL_TEXT}`);
  const retry = bob.queued.shift();
  assert.equal(retry.id, firstSend.id);
  assert.equal(retry.baseRevision, 1);
  bob.socket.emit('code_operation', retry);
  await waitFor(() => alice.session.cursor.revision === 2 && bob.session.cursor.revision === 2);
  assert.equal(alice.session.text, `AB${INITIAL_TEXT}`);
  assert.equal(bob.session.text, `AB${INITIAL_TEXT}`);
});

test('replays an accepted edit with a missed acknowledgment and submits only the local buffer', async (t) => {
  const fixture = await createFixture(t);
  const alice = await fixture.open('alice_bob');
  const bob = await fixture.open('alice_bob', { holdSubmit: true });
  insert(bob.session, 0, 'B');
  insert(bob.session, 1, '+');
  const accepted = bob.queued.shift();
  bob.session.disconnect();
  bob.socket.emit('code_operation', accepted);
  await waitFor(() => alice.session.cursor.revision === 1);

  bob.socket.disconnect().connect();
  await bob.sync();
  assert.equal(bob.queued.length, 1);
  const buffered = bob.queued.shift();
  assert.notEqual(buffered.id, accepted.id);
  assert.equal(buffered.baseRevision, 1);
  bob.socket.emit('code_operation', buffered);
  await waitFor(() => alice.session.cursor.revision === 2 && bob.session.cursor.revision === 2);
  assert.equal(alice.session.text, `B+${INITIAL_TEXT}`);
  assert.equal(bob.session.text, `B+${INITIAL_TEXT}`);
});

test('merges overlapping deletes and preserves a concurrent insertion inside the deleted range', async (t) => {
  const fixture = await createFixture(t);
  const alice = await fixture.open('alice_bob');
  const bob = await fixture.open('alice_bob');
  alice.session.change([{ rangeOffset: 0, rangeLength: INITIAL_TEXT.length, text: 'abcdef' }]);
  await waitFor(() => bob.session.cursor.revision === 1);

  alice.session.change([{ rangeOffset: 1, rangeLength: 3, text: '' }]);
  bob.session.change([{ rangeOffset: 2, rangeLength: 2, text: 'X' }]);
  await waitFor(() => alice.session.cursor.revision === 3 && bob.session.cursor.revision === 3);
  assert.equal(alice.session.text, 'aXef');
  assert.equal(bob.session.text, 'aXef');
});

test('preserves UTF-16 offsets and applies a multi-range change in Monaco event order', async (t) => {
  const fixture = await createFixture(t);
  const alice = await fixture.open('alice_bob');
  const bob = await fixture.open('alice_bob');
  alice.session.change([{ rangeOffset: 0, rangeLength: INITIAL_TEXT.length, text: '😅abc\nxyz' }]);
  await waitFor(() => bob.session.cursor.revision === 1);
  bob.session.change([
    { rangeOffset: 6, rangeLength: 1, text: 'X' },
    { rangeOffset: 2, rangeLength: 2, text: 'AB' },
  ]);
  await waitFor(() => alice.session.cursor.revision === 2);
  assert.equal(alice.session.text, '😅ABc\nXyz');
  assert.equal(bob.session.text, '😅ABc\nXyz');
});

test('rejects room-crossing access and malformed operations without mutating the shared document', async (t) => {
  const fixture = await createFixture(t);
  const alice = await fixture.open('alice_bob');
  const outsider = await fixture.open('alice_bob', { join: false });
  assert.equal(outsider.response.error, 'unavailable');
  for (const operation of [[100], [0], [{ insert: 'unexpected' }]]) {
    const bad = await emitWithAck(alice.socket, 'code_operation', {
      room: 'alice_bob', generation: alice.session.cursor.generation, baseRevision: 0,
      id: 'malformed', operation,
    });
    assert.equal(bad.error, 'invalid');
  }
  const late = await fixture.open('alice_bob');
  assert.equal(late.session.text, INITIAL_TEXT);
  assert.equal(late.session.cursor.revision, 0);
});
