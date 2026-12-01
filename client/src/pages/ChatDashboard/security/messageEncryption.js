export const ENCRYPTED_PREFIX = "nexus-e2ee-v1:";
const curve = { name: "ECDH", namedCurve: "P-256" };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
function encode(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const decode = (text) => Uint8Array.from(atob(text), char => char.charCodeAt(0));

export async function createDeviceKey() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(curve, false, ["deriveBits"]);
  return { deviceId: crypto.randomUUID(), publicKey: await crypto.subtle.exportKey("jwk", publicKey), privateKey };
}

async function deriveWrappingKey(privateKey, publicJwk, usage) {
  const publicKey = await crypto.subtle.importKey("jwk", publicJwk, curve, false, []);
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const keyMaterial = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(32),
      info: encoder.encode("nexus-e2ee-v1-content-key"),
    },
    keyMaterial,
    { name: "AES-KW", length: 256 },
    false,
    [usage],
  );
}

function messageAlgorithm(iv, room) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(room) };
}

export async function encryptForDevices(text, room, devices) {
  const ephemeral = await createDeviceKey();
  const contentKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(messageAlgorithm(iv, room), contentKey, encoder.encode(text));
  const keys = await Promise.all(devices.map(async ({ deviceId, publicKey }) => {
    const wrappingKey = await deriveWrappingKey(ephemeral.privateKey, publicKey, "wrapKey");
    const wrappedKey = await crypto.subtle.wrapKey("raw", contentKey, wrappingKey, "AES-KW");
    return [deviceId, encode(wrappedKey)];
  }));
  return ENCRYPTED_PREFIX + JSON.stringify({
    key: ephemeral.publicKey,
    iv: encode(iv),
    content: encode(ciphertext),
    devices: Object.fromEntries(keys),
  });
}

export async function decryptForDevice(message, room, device) {
  const { key, iv, content, devices } = JSON.parse(message.slice(ENCRYPTED_PREFIX.length));
  if (!Object.hasOwn(devices, device.deviceId)) {
    throw new Error("This message was encrypted for a different device.");
  }
  const wrappingKey = await deriveWrappingKey(device.privateKey, key, "unwrapKey");
  const contentKey = await crypto.subtle.unwrapKey(
    "raw", decode(devices[device.deviceId]), wrappingKey, "AES-KW", "AES-GCM", false, ["decrypt"],
  );
  return decoder.decode(await crypto.subtle.decrypt(
    messageAlgorithm(decode(iv), room), contentKey, decode(content),
  ));
}
