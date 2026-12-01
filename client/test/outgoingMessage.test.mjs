import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeviceKey, decryptForDevice } from '../src/pages/ChatDashboard/security/messageEncryption.js';
import { MissingContactKeysError, prepareQueuedDelivery, sealQueuedMessage } from '../src/pages/ChatDashboard/security/outgoingMessage.js';

test('a queued message remains encrypted until recipient keys become available', async () => {
  const text = 'hello from the encrypted queue';
  const room = 'test-room';
  const sender = await createDeviceKey();
  const recipient = await createDeviceKey();
  const sealed = await sealQueuedMessage(text, room, sender);
  assert.ok(!sealed.includes(text));
  await assert.rejects(decryptForDevice(sealed, room, recipient));

  const entry = { room, sealed };
  assert.equal(await prepareQueuedDelivery(entry, sender, async () => {
    throw new MissingContactKeysError();
  }), null);
  await assert.rejects(prepareQueuedDelivery(entry, sender, async () => {
    throw new Error('Network failure');
  }), /Network failure/);

  const ready = await prepareQueuedDelivery(entry, sender, async () => [sender, recipient]);
  assert.equal(await decryptForDevice(ready.ciphertext, room, recipient), text);
});
