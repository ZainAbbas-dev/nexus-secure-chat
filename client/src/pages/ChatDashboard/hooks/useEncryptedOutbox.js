import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import axios from 'axios';
import { authConfig, getConversationDevices } from '../security/deviceDirectory';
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
    if (!userId) return;
    let active = true;
    let timer;
    let running = false;
    const displayCache = new Map();
    const reasons = new Map();
    const setRoomReason = (room, reason) => {
      if (!active) return;
      reasons.set(room, reason);
      setPending(previous => previous.map(message =>
        message.room_id === room && message.pendingReason !== reason
          ? { ...message, pendingReason: reason } : message));
    };
    async function deliver() {
      if (!active || running) return;
      running = true;
      clearTimeout(timer);
      try {
        const entries = await listPendingMessages(userId);
        if (!active) return;
        if (!entries.length) {
          displayCache.clear();
          reasons.clear();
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
          const bubble = displayCache.get(entry.id);
          const pendingReason = reasons.get(entry.room);
          return pendingReason ? { ...bubble, pendingReason } : bubble;
        }));
        if (!active) return;
        setPending(bubbles);
        const blockedRooms = new Set();
        for (const entry of entries) {
          if (!active) return;
          if (blockedRooms.has(entry.room)) continue;
          try {
            const delivery = await prepareQueuedDelivery(entry, device, () =>
              getConversationDevices(api, userId, entry.contactId));
            if (!delivery) {
              setRoomReason(entry.room, 'Waiting for contact’s encryption key');
              blockedRooms.add(entry.room);
              continue;
            }
            if (!active) return;
            const time = formatTime(entry.createdAt);
            const { data: result } = await axios.post(`${api}/api/messages`, {
              room: entry.room, message: delivery.ciphertext, time, clientMessageId: entry.id,
            }, { ...authConfig(), timeout: 12000 });
            if (!result?.id) throw new Error('Missing message acknowledgement');
            await removePendingMessage(entry.id);
            if (active) {
              setPending(previous => previous.filter(message => message.tempId !== entry.id));
              notifyDelivered(result, delivery.text);
            }
          } catch (error) {
            setRoomReason(entry.room, error.response?.status === 401
              ? 'Sign in again to send' : 'Couldn’t send yet. Retrying…');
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
    socket?.on('connect', run);
    window.addEventListener('online', run);
    run();
    return () => {
      wake.current = null;
      socket?.off('connect', run);
      window.removeEventListener('online', run);
      active = false;
      clearTimeout(timer);
    };
  }, [api, socket, userId]);

  return { queueMessage, pending };
}
