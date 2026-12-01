const { getRoomParticipantIds } = require('./identity');

const unavailable = { ok: false, reason: 'unavailable' };
const accepted = { ok: true };
const validCallId = (value) => typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value);
const validDescription = (value, type) => value?.type === type && typeof value.sdp === 'string' && value.sdp.length <= 200_000;

function attachCallSignaling(io, { getParticipants = getRoomParticipantIds, ringTimeout = 30_000 } = {}) {
  const socketsByAccount = new Map();
  const busyAccounts = new Map();
  const calls = new Map();

  function finish(call, reason) {
    clearTimeout(call.timer);
    calls.delete(call.id);
    busyAccounts.delete(call.callerAccount);
    busyAccounts.delete(call.recipientAccount);
    io.to([call.caller, ...(call.recipient ? [call.recipient] : call.ringing)])
      .emit('call_ended', { callId: call.id, reason });
  }

  io.on('connection', (socket) => {
    const account = socket.data.user;
    if (!account) return;
    let pendingCall = null;
    if (!socketsByAccount.has(account.id)) socketsByAccount.set(account.id, new Set());
    const deviceSockets = socketsByAccount.get(account.id);
    deviceSockets.add(socket.id);

    function handle(event, action) {
      socket.on(event, async (request, reply) => {
        try {
          const result = await action(request ?? {});
          if (typeof reply === 'function') reply(result);
        } catch (error) {
          console.error('Call signaling failed:', error.message);
          if (typeof reply === 'function') reply(unavailable);
        }
      });
    }

    handle('call_user', async ({ callId, room, offer, type }) => {
      if (pendingCall || !validCallId(callId) || !validDescription(offer, 'offer') || !['audio', 'video'].includes(type)) {
        return unavailable;
      }
      pendingCall = callId;
      try {
        const participants = await getParticipants(room);
        if (pendingCall !== callId || !socket.connected || !participants.includes(account.id) || calls.has(callId)) {
          return unavailable;
        }
        const recipientAccount = participants.find((id) => id !== account.id);
        const ringing = [...(socketsByAccount.get(recipientAccount) ?? [])];
        if (!ringing.length) return { ok: false, reason: 'offline' };
        if (busyAccounts.has(account.id) || busyAccounts.has(recipientAccount)) {
          return { ok: false, reason: 'busy' };
        }
        const call = { id: callId, caller: socket.id, callerAccount: account.id, recipientAccount, ringing, recipient: null };
        calls.set(callId, call);
        busyAccounts.set(account.id, call);
        busyAccounts.set(recipientAccount, call);
        call.timer = setTimeout(() => finish(call, 'timeout'), ringTimeout);
        call.timer.unref();
        io.to(ringing).emit('incoming_call', { callId, room, offer, type, from: account.full_name });
        return accepted;
      } finally {
        if (pendingCall === callId) pendingCall = null;
      }
    });

    handle('answer_call', ({ callId, answer }) => {
      const call = calls.get(callId);
      if (!call || call.recipient || !call.ringing.includes(socket.id) || !validDescription(answer, 'answer')) {
        return unavailable;
      }
      call.recipient = socket.id;
      clearTimeout(call.timer);
      const otherTabs = call.ringing.filter((id) => id !== socket.id);
      if (otherTabs.length) io.to(otherTabs).emit('call_ended', { callId, reason: 'answered' });
      io.to(call.caller).emit('call_accepted', { callId, answer });
      return accepted;
    });

    handle('ice_candidate', ({ callId, candidate }) => {
      const call = calls.get(callId);
      if (!call || typeof candidate?.candidate !== 'string' || candidate.candidate.length > 4096) return unavailable;
      const destination = call.caller === socket.id ? call.recipient ?? call.ringing
        : call.recipient === socket.id ? call.caller : null;
      if (!destination) return unavailable;
      io.to(destination).emit('receive_ice_candidate', { callId, candidate });
      return accepted;
    });

    handle('end_call', ({ callId }) => {
      if (pendingCall === callId) {
        pendingCall = null;
        return accepted;
      }
      const call = calls.get(callId);
      if (!call) return unavailable;
      if (call.caller === socket.id || call.recipient === socket.id) finish(call, 'ended');
      else if (!call.recipient && call.ringing.includes(socket.id)) finish(call, 'declined');
      else return unavailable;
      return accepted;
    });

    socket.on('disconnect', () => {
      pendingCall = null;
      deviceSockets.delete(socket.id);
      if (!deviceSockets.size) socketsByAccount.delete(account.id);
      const call = busyAccounts.get(account.id);
      if (!call) return;
      if (call.caller === socket.id || call.recipient === socket.id) finish(call, 'disconnected');
      else if (!call.recipient && call.ringing.every((id) => !deviceSockets.has(id))) finish(call, 'disconnected');
    });
  });
}

module.exports = { attachCallSignaling };
