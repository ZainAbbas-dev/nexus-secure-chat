import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { getConversationDevices } from '../security/deviceDirectory';
import { getDevice } from '../security/deviceStorage';
import { prepareQueuedDelivery, sealQueuedMessage } from '../security/outgoingMessage';
import { listPendingMessages, removePendingMessage, savePendingMessage } from '../security/outboxStorage';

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
    setPending(previous => [...previous, entry]);
    wake.current?.();
  }, [userId]);

  useEffect(() => {
    if (!userId || !socket) return;
    let active = true;
    let timer;
    let running = false;
    async function deliver() {
      if (!active || running) return;
      running = true;
      clearTimeout(timer);
      try {
        const entries = await listPendingMessages(userId);
        if (!active) return;
        setPending(entries);
        if (!entries.length || !socket.connected) return;
        const device = await getDevice(userId);
        const blockedRooms = new Set();
        for (const entry of entries.sort((a, b) => a.createdAt - b.createdAt)) {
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
            const time = new Date(entry.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
            const result = await socket.timeout(8000).emitWithAck('send_message', {
              room: entry.room, message: delivery.ciphertext, time, clientMessageId: entry.id,
            });
            if (!result?.id) {
              blockedRooms.add(entry.room);
              continue;
            }
            await removePendingMessage(entry.id);
            if (active) {
              setPending(previous => previous.filter(message => message.id !== entry.id));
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
