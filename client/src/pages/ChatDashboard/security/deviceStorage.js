import { createDeviceKey } from "./messageEncryption";

let databaseRequest;

function deviceDatabase() {
  databaseRequest ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("nexus-device-keys", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("devices");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      databaseRequest = undefined;
      reject(request.error);
    };
  });
  return databaseRequest;
}

function readDevice(db, userId) {
  return new Promise((resolve, reject) => {
    const request = db.transaction("devices").objectStore("devices").get(userId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function getDevice(userId) {
  const db = await deviceDatabase();
  const existing = await readDevice(db, userId);
  if (existing) return existing;
  const device = await createDeviceKey();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction("devices", "readwrite");
      transaction.objectStore("devices").add(device, userId);
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
    return device;
  } catch (error) {
    const concurrentlyCreated = await readDevice(db, userId);
    if (concurrentlyCreated) return concurrentlyCreated;
    throw error;
  }
}
