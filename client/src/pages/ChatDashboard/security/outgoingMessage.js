import { encryptForDevices } from './messageEncryption.js';

export const STANDARD_PREFIX = 'nexus-standard-v1:';

export class MissingContactKeysError extends Error {}

export async function prepareOutgoingMessage({ text, room, loadDevices, confirmStandardDelivery }) {
  try {
    return await encryptForDevices(text, room, await loadDevices());
  } catch (error) {
    if (!(error instanceof MissingContactKeysError)) throw error;
    return confirmStandardDelivery() ? STANDARD_PREFIX + text : null;
  }
}
