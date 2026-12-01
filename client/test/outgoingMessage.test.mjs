import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeviceKey, decryptForDevice } from '../src/pages/ChatDashboard/security/messageEncryption.js';
import { MissingContactKeysError, prepareOutgoingMessage, STANDARD_PREFIX } from '../src/pages/ChatDashboard/security/outgoingMessage.js';

const text = 'hello';
const room = 'test-room';
const missing = async () => { throw new MissingContactKeysError(); };

test('a message without recipient keys requires individual consent', async () => {
  assert.equal(await prepareOutgoingMessage({ text, room, loadDevices: missing, confirmStandardDelivery: () => false }), null);
  assert.equal(await prepareOutgoingMessage({ text, room, loadDevices: missing, confirmStandardDelivery: () => true }), STANDARD_PREFIX + text);
});

test('an unrelated key lookup error never falls back', async () => {
  const loadDevices = async () => { throw new Error('Network failure'); };
  await assert.rejects(prepareOutgoingMessage({ text, room, loadDevices, confirmStandardDelivery: () => assert.fail() }), /Network failure/);
});

test('registered contacts still get encrypted messages', async () => {
  const device = await createDeviceKey();
  const message = await prepareOutgoingMessage({
    text, room, loadDevices: async () => [device], confirmStandardDelivery: () => assert.fail(),
  });
  assert.equal(await decryptForDevice(message, room, device), text);
});
