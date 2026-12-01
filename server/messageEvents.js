const pool = require('./config/db');
const { isDatabaseId, isRoomMember } = require('./identity');

const unavailable = { ok: false, error: 'Conversation or message unavailable' };

function isEncryptedEnvelope(message) {
  const prefix = 'nexus-e2ee-v1:';
  if (typeof message !== 'string' || !message.startsWith(prefix)) return false;
  try {
    const { key, iv, content, devices } = JSON.parse(message.slice(prefix.length));
    return key?.kty === 'EC' && key.crv === 'P-256' &&
      typeof iv === 'string' && typeof content === 'string' &&
      devices && !Array.isArray(devices) && typeof devices === 'object' && Object.keys(devices).length > 0;
  } catch {
    return false;
  }
}

async function saveEncryptedMessage(request, { id: userId, full_name: fullName }) {
  const { room, message, time, tempId, clientMessageId } = request ?? {};
  if (!isEncryptedEnvelope(message) || typeof time !== 'string' || time.length > 10) return unavailable;
  if (clientMessageId != null && (
    typeof clientMessageId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(clientMessageId)
  )) return unavailable;
  if (!await isRoomMember(room, userId)) return unavailable;

  const { rows } = await pool.query(
    `INSERT INTO messages (room_id, author, author_id, message, time, status, client_message_id)
     VALUES ($1, $2, $3, $4, $5, 'sent', $6)
     ON CONFLICT (author_id, room_id, client_message_id) DO NOTHING RETURNING *`,
    [room, fullName || 'Unknown', userId, message, time, clientMessageId ?? null]
  );
  const optimisticId = typeof tempId === 'string' && tempId.length <= 100 ? { tempId } : {};
  if (rows.length) return { ...rows[0], ...optimisticId };

  const existing = await pool.query(
    'SELECT * FROM messages WHERE author_id = $1 AND room_id = $2 AND client_message_id = $3',
    [userId, room, clientMessageId]
  );
  return existing.rowCount ? { ...existing.rows[0], ...optimisticId, replayed: true } : unavailable;
}

function attachMessageEvents(socket) {
  const { id: userId } = socket.data.user;
  const personalMarker = `user:${userId}`;
  const pendingJoins = new Map();

  function handle(event, action, afterReply) {
    socket.on(event, async (request, reply) => {
      try {
        const result = await action(request);
        if (typeof reply === 'function' && result) reply(result);
        afterReply?.(result);
      } catch (error) {
        console.error(`${event} failed:`, error.message);
        if (typeof reply === 'function') reply({ ok: false, error: 'Chat operation failed' });
      }
    });
  }

  handle('join_room', (room) => {
    if (typeof room !== 'string' || room === socket.id) return unavailable;
    if (socket.rooms.has(room)) return { ok: true };
    if (pendingJoins.has(room)) return pendingJoins.get(room);

    const join = (async () => {
      if (!await isRoomMember(room, userId) || pendingJoins.get(room) !== join || !socket.connected) {
        return unavailable;
      }
      await socket.join(room);
      return { ok: true };
    })().finally(() => {
      if (pendingJoins.get(room) === join) pendingJoins.delete(room);
    });
    pendingJoins.set(room, join);
    return join;
  });

  socket.on('leave_room', (room) => {
    if (typeof room !== 'string' || room === socket.id) return;
    pendingJoins.delete(room);
    socket.leave(room);
  });

  handle('send_message', request => saveEncryptedMessage(request, socket.data.user), saved => {
    if (saved.id && !saved.replayed) socket.to(saved.room_id).emit('receive_message', saved);
  });

  function receipt(event, status, previousStatuses) {
    handle(event, async (request) => {
      const { room, messageId } = request ?? {};
      if (!isDatabaseId(messageId) || !await isRoomMember(room, userId)) return unavailable;
      const { rowCount } = await pool.query(
        `UPDATE messages SET status = $1 WHERE id = $2 AND room_id = $3
         AND author_id IS DISTINCT FROM $4 AND status = ANY($5::text[]) AND is_deleted IS NOT TRUE`,
        [status, messageId, room, userId, previousStatuses]
      );
      if (rowCount) socket.to(room).emit(event, { id: messageId });
    });
  }

  receipt('message_delivered', 'delivered', ['sent']);
  receipt('message_read', 'read', ['sent', 'delivered']);

  handle('delete_message', async (request) => {
    const { messageId, type, room } = request ?? {};
    if (!isDatabaseId(messageId) || (type !== 'everyone' && type !== 'me')) return unavailable;
    if (!await isRoomMember(room, userId)) return unavailable;

    if (type === 'everyone') {
      const { rowCount } = await pool.query(
        `UPDATE messages SET is_deleted = true, message = '[DELETED]'
         WHERE id = $1 AND room_id = $2 AND author_id = $3`,
        [messageId, room, userId]
      );
      if (!rowCount) return unavailable;
      socket.to(room).emit('message_deleted_everyone', messageId);
    } else {
      const { rowCount } = await pool.query(
        `UPDATE messages SET deleted_for = CASE WHEN $3 = ANY(COALESCE(deleted_for, '{}'))
             THEN deleted_for ELSE array_append(COALESCE(deleted_for, '{}'), $3) END
         WHERE id = $1 AND room_id = $2`,
        [messageId, room, personalMarker]
      );
      if (!rowCount) return unavailable;
    }
    return { ok: true };
  });

  handle('clear_chat', async (request) => {
    const { room } = request ?? {};
    if (!await isRoomMember(room, userId)) return unavailable;

    await pool.query(
      `UPDATE messages SET deleted_for = array_append(COALESCE(deleted_for, '{}'), $2)
       WHERE room_id = $1 AND array_position(deleted_for, $2) IS NULL`,
      [room, personalMarker]
    );
    return { ok: true };
  });
}

module.exports = { attachMessageEvents, saveEncryptedMessage };
