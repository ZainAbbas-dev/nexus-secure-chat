const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const jwt = require('jsonwebtoken');
const { Client } = require('pg');

const testDatabase = process.env.NEXUS_TEST_DATABASE_URL;

test('authenticated chat keeps message ownership and personal deletion tied to account IDs', { skip: !testDatabase, timeout: 10000 }, async (t) => {
  const { io } = await import('../../client/node_modules/socket.io-client/build/esm/index.js');
  const db = new Client({ connectionString: testDatabase });
  const schema = `message_test_${randomUUID().replaceAll('-', '')}`;
  await db.connect();
  t.after(async () => {
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.end();
  });
  await db.query(`CREATE SCHEMA ${schema}`);
  await db.query(`SET search_path TO ${schema}`);
  await db.query(`
    CREATE TABLE users (id SERIAL PRIMARY KEY, full_name VARCHAR(100), email VARCHAR(100) UNIQUE NOT NULL,
      avatar TEXT, about TEXT, status TEXT);
    CREATE TABLE messages (id SERIAL PRIMARY KEY, room_id VARCHAR(255) NOT NULL, author VARCHAR(100) NOT NULL,
      message TEXT, time VARCHAR(10), status VARCHAR(20) DEFAULT 'sent', is_deleted BOOLEAN DEFAULT false,
      deleted_for TEXT[] DEFAULT '{}');
    INSERT INTO users (full_name, email) VALUES ('Same Display Name', 'alice@example.test'),
      ('Same Display Name', 'bob@example.test'), ('Other User', 'charlie@example.test');
  `);

  const temporaryServer = createServer().listen(0, '127.0.0.1');
  await once(temporaryServer, 'listening');
  const port = temporaryServer.address().port;
  await new Promise(resolve => temporaryServer.close(resolve));
  const workerUrl = new URL(testDatabase);
  workerUrl.searchParams.set('options', `-csearch_path=${schema}`);
  const secret = randomUUID();
  const worker = spawn(process.execPath, ['server.js'], {
    cwd: `${__dirname}/..`,
    env: { ...process.env, DATABASE_URL: workerUrl.toString(), JWT_SECRET: secret, PORT: String(port) },
  });
  t.after(async () => {
    if (worker.exitCode !== null) return;
    worker.kill();
    await once(worker, 'exit');
  });
  let logs = '';
  worker.stdout.on('data', chunk => { logs += chunk; });
  worker.stderr.on('data', chunk => { logs += chunk; });
  for (let attempt = 0; !logs.includes('Nexus Backend running'); attempt++) {
    if (attempt === 100 || worker.exitCode !== null) throw new Error(`Chat server did not start: ${logs}`);
    await delay(30);
  }

  const origin = `http://127.0.0.1:${port}`;
  const room = 'alice@example.test_bob@example.test';
  const token = id => jwt.sign({ id }, secret, { expiresIn: '5m' });
  const history = id => fetch(`${origin}/api/messages/${encodeURIComponent(room)}`, {
    headers: id ? { Authorization: `Bearer ${token(id)}` } : {},
  });
  const socket = async id => {
    const connection = io(origin, { auth: { token: token(id) }, reconnection: false, ackTimeout: 2000 });
    t.after(() => connection.disconnect());
    await once(connection, 'connect');
    return connection;
  };

  await t.test('simultaneous registration of the same device is idempotent', async () => {
    const deviceId = randomUUID();
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const register = (id) => fetch(`${origin}/api/e2ee/devices/${deviceId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token(id)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicKey: publicKey.export({ format: 'jwk' }) }),
    });
    const responses = await Promise.all(Array.from({ length: 24 }, () => register(1)));
    assert.deepEqual([...new Set(responses.map(response => response.status))], [200]);
    assert.equal((await register(2)).status, 409);
  });

  const profile = await fetch(`${origin}/api/users/profile`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token(3)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ full_name: 'Updated Profile', about: 'Local check', status: 'Busy' }),
  });
  assert.equal(profile.status, 200);
  assert.equal((await profile.json()).id, 3);

  assert.equal((await history()).status, 401);
  assert.equal((await history(3)).status, 403);
  const alice = await socket(1);
  const bob = await socket(2);
  const charlie = await socket(3);
  assert.deepEqual(await alice.emitWithAck('join_room', room), { ok: true });
  assert.deepEqual(await bob.emitWithAck('join_room', room), { ok: true });
  assert.equal((await charlie.emitWithAck('join_room', room)).ok, false);
  const { createDeviceKey, encryptForDevices } = await import('../../client/src/pages/ChatDashboard/security/messageEncryption.js');
  const message = await encryptForDevices('encrypted test message', room, [await createDeviceKey()]);
  const operation = { room, message, time: '13:25', clientMessageId: randomUUID() };
  assert.equal((await alice.emitWithAck('send_message', { ...operation, message: 'nexus-standard-v1:hello' })).ok, false);
  const post = (id, body) => fetch(`${origin}/api/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token(id)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal((await post(3, operation)).status, 422);
  assert.equal((await post(1, { ...operation, message: 'unencrypted' })).status, 422);
  const incoming = once(bob, 'receive_message');
  const response = await post(1, operation);
  assert.equal(response.status, 201);
  const saved = await response.json();
  assert.equal((await incoming)[0].id, saved.id);
  assert.equal((await post(1, operation)).status, 200);
  const replay = await alice.emitWithAck('send_message', { ...operation, tempId: 'retry' });
  assert.equal(replay.id, saved.id);
  assert.equal(replay.replayed, true);
  assert.equal((await (await history(1)).json()).length, 1);
  assert.equal(saved.status, 'sent');
  assert.equal(saved.author_id, 1);
  assert.equal(saved.author, 'Same Display Name');
  const delivered = once(alice, 'message_delivered');
  bob.emit('message_delivered', { room, messageId: saved.id });
  assert.deepEqual(await delivered, [{ id: saved.id }]);
  assert.equal((await (await history(1)).json())[0].status, 'delivered');
  const receipt = once(alice, 'message_read');
  bob.emit('message_read', { room, messageId: saved.id });
  assert.deepEqual(await receipt, [{ id: saved.id }]);
  assert.equal((await (await history(1)).json())[0].status, 'read');
  assert.equal((await bob.emitWithAck('delete_message', { room, messageId: saved.id, type: 'everyone' })).ok, false);
  assert.deepEqual(await bob.emitWithAck('delete_message', { room, messageId: saved.id, type: 'me' }), { ok: true });
  const [hiddenForBob] = await (await history(2)).json();
  assert.deepEqual(hiddenForBob.deleted_for, ['user:2']);
  assert.equal(hiddenForBob.message, message);
  const [visibleToAlice] = await (await history(1)).json();
  assert.equal(visibleToAlice.id, saved.id);
  assert.deepEqual(await alice.emitWithAck('delete_message', { room, messageId: saved.id, type: 'everyone' }), { ok: true });
  const [deleted] = await (await history(1)).json();
  assert.equal(deleted.is_deleted, true);
  assert.equal(deleted.message, '[DELETED]');

  const { rows: [legacy] } = await db.query(
    "INSERT INTO messages (room_id, author, message) VALUES ($1, 'Same Display Name', 'legacy message') RETURNING id",
    [room]
  );
  assert.deepEqual(await alice.emitWithAck('clear_chat', { room }), { ok: true });
  const legacyRecord = (await (await history(1)).json()).find(message => message.id === legacy.id);
  assert.deepEqual(legacyRecord.deleted_for, ['user:1']);
  assert.equal(legacyRecord.author_id, null);
  assert.equal(legacyRecord.message, 'legacy message');
});
