import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptForDevices, decryptForDevice, createDeviceKey } from '../src/pages/ChatDashboard/security/messageEncryption.js';

test('all included devices can decrypt the message and unrelated devices cannot', async () => {
  const sender = await createDeviceKey();
  const recipient = await createDeviceKey();
  const other = await createDeviceKey();
  const text = 'Hello 🔐';
  const encrypted = await encryptForDevices(text, 'room', [sender, recipient]);
  assert.ok(!encrypted.includes(text));
  assert.equal(await decryptForDevice(encrypted, 'room', sender), text);
  assert.equal(await decryptForDevice(encrypted, 'room', recipient), text);
  await assert.rejects(decryptForDevice(encrypted, 'room', other), /device/);
  await assert.rejects(decryptForDevice(encrypted, 'different room', recipient));
});

test('modified ciphertext is rejected', async () => {
  const device = await createDeviceKey();
  const encrypted = await encryptForDevices('message', 'room', [device]);
  const separator = encrypted.indexOf(':');
  const payload = JSON.parse(encrypted.slice(separator + 1));
  payload.content = (payload.content[0] === 'A' ? 'B' : 'A') + payload.content.slice(1);
  const modified = encrypted.slice(0, separator + 1) + JSON.stringify(payload);
  await assert.rejects(decryptForDevice(modified, 'room', device));
});
