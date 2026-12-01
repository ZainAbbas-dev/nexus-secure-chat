let databaseRequest;

function database() {
  databaseRequest ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('nexus-message-outbox', 1);
    request.onupgradeneeded = () => request.result
      .createObjectStore('messages', { keyPath: 'id' }).createIndex('user', 'userId');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      databaseRequest = undefined;
      reject(request.error);
    };
  });
  return databaseRequest;
}

async function transaction(mode, operation) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('messages', mode);
    const request = operation(tx.objectStore('messages'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

export const savePendingMessage = (entry) => transaction('readwrite', store => store.put(entry));
export const removePendingMessage = (id) => transaction('readwrite', store => store.delete(id));
export const listPendingMessages = (userId) => transaction('readonly', store => store.index('user').getAll(userId));
