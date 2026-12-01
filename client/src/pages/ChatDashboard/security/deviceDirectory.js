import axios from "axios";
import { getDevice } from "./deviceStorage";
import { MissingContactKeysError } from "./outgoingMessage";

export function authConfig() {
  return { headers: { Authorization: `Bearer ${localStorage.getItem("nexus_token")}` } };
}

export async function registerDevice(api, userId, config = { ...authConfig(), timeout: 8000 }) {
  const device = await getDevice(userId);
  await axios.put(`${api}/api/e2ee/devices/${device.deviceId}`, {
    publicKey: device.publicKey,
  }, config);
  return device;
}

export async function getConversationDevices(api, userId, contactId) {
  const config = { ...authConfig(), timeout: 8000 };
  const device = await registerDevice(api, userId, config);
  const list = (id) => axios.get(`${api}/api/e2ee/users/${id}/devices`, config)
    .then(({ data }) => data.devices);
  const [ownDevices, contactDevices] = await Promise.all([list(userId), list(contactId)]);
  if (!contactDevices.length) {
    throw new MissingContactKeysError("The recipient has no encryption keys.");
  }
  // The sender's local key remains included even if directory results are stale.
  const devices = new Map([...ownDevices, ...contactDevices, device]
    .map(entry => [entry.deviceId, entry]));
  return [...devices.values()];
}
