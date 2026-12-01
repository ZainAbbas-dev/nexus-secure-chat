import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { getConversationDevices } from '../security/deviceDirectory';
import { getDevice } from '../security/deviceStorage';
import { decryptForDevice } from '../security/messageEncryption';
import { prepareQueuedDelivery, sealQueuedMessage } from '../security/outgoingMessage';
import { listPendingMessages, removePendingMessage, savePendingMessage } from '../security/outboxStorage';

const formatTime = (timestamp) => new Date(timestamp).toLocaleTimeString([], {
  hour: '2-digit', minute: '2-digit', hour12: false,
});

const pendingBubble = (entry, text) => ({
  tempId: entry.id,
  client_message_id: entry.id,
  author_id: entry.userId,
  room_id: entry.room,
  message: text,
  time: formatTime(entry.createdAt),
  status: 'pending',
});

export function useEncryptedOutbox({ api, socket, userId, onDelivered }) {
  const [pending, setPending] = useState([]);
  const wake = useRef(null);
  const notifyDelivered = useEffectEvent(onDelivered);

  const queueMessage = useCallback(async ({ text, room, contactId }) => {
    const device = await getDevice(userId);
    const entry = {
      id: crypto.randomUUID(), userId, contactId, room, createdAt: Date.now(),
      sealed: await sealQueuedMessage(text, room, device),
    };
    await savePendingMessage(entry);
    setPending(previous => previous.some(message => message.tempId === entry.id)
      ? previous : [...previous, pendingBubble(entry, text)]);
    wake.current?.();
  }, [userId]);

  useEffect(() => {
    if (!userId || !socket) return;
    let active = true;
    let timer;
    let running = false;
    const displayCache = new Map();
    async function deliver() {
      if (!active || running) return;
      running = true;
      clearTimeout(timer);
      try {
        const entries = await listPendingMessages(userId);
        if (!active) return;
        if (!entries.length) {
          displayCache.clear();
          setPending(previous => previous.length ? [] : previous);
          return;
        }
        const device = await getDevice(userId);
        const ids = new Set(entries.map(entry => entry.id));
        for (const id of displayCache.keys()) {
          if (!ids.has(id)) displayCache.delete(id);
        }
        entries.sort((a, b) => a.createdAt - b.createdAt);
        const bubbles = await Promise.all(entries.map(async entry => {
          if (!displayCache.has(entry.id)) {
            const text = await decryptForDevice(entry.sealed, entry.room, device)
              .catch(() => '[Queued message unavailable on this device]');
            displayCache.set(entry.id, pendingBubble(entry, text));
          }
          return displayCache.get(entry.id);
        }));
        if (!active) return;
        setPending(bubbles);
        if (!socket.connected) return;
        const blockedRooms = new Set();
        for (const entry of entries) {
          if (!active || !socket.connected) return;
          if (blockedRooms.has(entry.room)) continue;
          try {
            const delivery = await prepareQueuedDelivery(entry, device, () =>
              getConversationDevices(api, userId, entry.contactId));
            if (!delivery) {
              blockedRooms.add(entry.room);
              continue;
            }
            if (!active || !socket.connected) return;
            const time = formatTime(entry.createdAt);
            const result = await socket.timeout(8000).emitWithAck('send_message', {
              room: entry.room, message: delivery.ciphertext, time, clientMessageId: entry.id,
            });
            if (!result?.id) {
              blockedRooms.add(entry.room);
              continue;
            }
            await removePendingMessage(entry.id);
            if (active) {
              setPending(previous => previous.filter(message => message.tempId !== entry.id));
              notifyDelivered(result, delivery.text);
            }
          } catch {
            blockedRooms.add(entry.room);
          }
        }
      } finally {
        running = false;
        if (active) timer = setTimeout(run, 3500);
      }
    }
    const run = () => void deliver().catch(() => {});
    wake.current = run;
    socket.on('connect', run);
    run();
    return () => {
      wake.current = null;
      socket.off('connect', run);
      active = false;
      clearTimeout(timer);
    };
  }, [api, socket, userId]);

  return { queueMessage, pending };
}
