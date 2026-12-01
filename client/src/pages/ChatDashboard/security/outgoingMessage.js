import { decryptForDevice, encryptForDevices } from './messageEncryption.js';

// Kept for displaying previously delivered messages.
export const STANDARD_PREFIX = 'nexus-standard-v1:';

export class MissingContactKeysError extends Error {}

export function sealQueuedMessage(text, room, device) {
  return encryptForDevices(text, room, [device]);
}

export async function prepareQueuedDelivery(entry, device, loadDevices) {
  let devices;
  try {
    devices = await loadDevices();
  } catch (error) {
    if (error instanceof MissingContactKeysError) return null;
    throw error;
  }
  const text = await decryptForDevice(entry.sealed, entry.room, device);
  return { text, ciphertext: await encryptForDevices(text, entry.room, devices) };
}
