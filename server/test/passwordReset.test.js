const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validatePassword, resetLink } = require('../controllers/passwordReset');

test('reset passwords respect bcrypt’s UTF-8 byte limit', () => {
  assert.equal(validatePassword('short'), false);
  assert.equal(validatePassword('valid passphrase'), true);
  assert.equal(validatePassword('😀'.repeat(19)), false);
});

test('reset links use the configured app origin and keep the token in the fragment', () => {
  const url = new URL(resetLink('https://chat.example/', 'token-value'));
  assert.equal(url.origin, 'https://chat.example');
  assert.equal(url.pathname, '/reset-password');
  assert.equal(url.search, '');
  assert.equal(url.hash, '#token=token-value');
});

test('email recovery updates the password once and rejects expired links', {
  skip: !process.env.NEXUS_TEST_DATABASE_URL,
}, async (t) => {
  const express = require('express');
  const { Client } = require('pg');
  const { randomUUID } = require('node:crypto');
  const { readFileSync } = require('node:fs');
  const { once } = require('node:events');
  const bcrypt = require('bcrypt');
  const { createPasswordReset } = require('../controllers/passwordReset');
  const settings = { CLIENT_URL: 'https://chat.example', RESEND_API_KEY: 'test', PASSWORD_RESET_FROM: 'test@example.test' };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const schema = 'password_test_' + randomUUID().replaceAll('-', '');
  const db = new Client({ connectionString: process.env.NEXUS_TEST_DATABASE_URL });
  await db.connect();
  t.after(async () => {
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.end();
  });
  await db.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}`);
  await db.query("CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE, password_hash TEXT)");
  await db.query("INSERT INTO users (email, password_hash) VALUES ('member@example.test', 'previous-hash')");
  await db.query(readFileSync(require.resolve('../migrations/004_password_resets.sql'), 'utf8'));

  const delivered = [];
  const routes = createPasswordReset({ db, sendEmail: async (email, link) => delivered.push({ email, link }) });
  const app = express();
  app.use(express.json());
  app.post('/forgot', routes.requestReset);
  app.post('/reset', routes.completeReset);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const post = (path, body) => fetch(`http://127.0.0.1:${server.address().port}/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const unknown = await post('forgot', { email: 'unknown@example.test' });
  const known = await post('forgot', { email: 'member@example.test' });
  assert.equal(unknown.status, 202);
  assert.equal(known.status, 202);
  assert.deepEqual(await unknown.json(), await known.json());
  await post('forgot', { email: 'member@example.test' });
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].email, 'member@example.test');
  const token = new URLSearchParams(new URL(delivered[0].link).hash.slice(1)).get('token');
  const password = 'new strong password';
  const attempts = await Promise.all([post('reset', { token, password }), post('reset', { token, password })]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 400]);
  const { rows } = await db.query('SELECT password_hash FROM users');
  assert.equal(await bcrypt.compare(password, rows[0].password_hash), true);
  await post('forgot', { email: 'member@example.test' });
  await db.query("UPDATE password_resets SET expires_at = NOW() - INTERVAL '1 minute'");
  const expired = new URLSearchParams(new URL(delivered[1].link).hash.slice(1)).get('token');
  assert.equal((await post('reset', { token: expired, password })).status, 400);
});
