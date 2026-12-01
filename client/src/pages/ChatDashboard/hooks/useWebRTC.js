import { useState, useRef, useEffect, useCallback } from 'react';

import { authConfig } from '../security/deviceDirectory';

const SETUP_TIMEOUT = 45_000;
const SIGNAL_TIMEOUT = 5000;
const CALL_ERRORS = {
  offline: 'This contact is offline.',
  busy: 'This contact is already in a call.',
  timeout: 'The call was not answered.',
  declined: 'The call was declined.',
  disconnected: 'The other device disconnected.',
};

function relayCandidate(call, candidate) {
  call.socket.emit('ice_candidate', { callId: call.id, candidate });
}

function releaseCandidates(call) {
  call.signalingReady = true;
  call.localCandidates.splice(0).forEach((candidate) => relayCandidate(call, candidate));
}

function addCandidate(pc, candidate) {
  pc.addIceCandidate(candidate).catch((error) => {
    if (pc.signalingState !== 'closed') console.error('Could not apply a call ICE candidate:', error.message);
  });
}

function releaseRemoteCandidates(call) {
  call.remoteCandidates.splice(0).forEach((candidate) => addCandidate(call.pc, candidate));
}

export const useWebRTC = (socket, user, room, apiUrl) => {
  const [callStatus, setCallStatus] = useState('idle');
  const [incomingCallData, setIncomingCallData] = useState(null);
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [callError, setCallError] = useState('');
  const callRef = useRef(null);

  const finishCall = useCallback((call, notify, error = '') => {
    if (!call || callRef.current !== call) return;
    callRef.current = null;
    clearTimeout(call.timer);
    call.pc?.close();
    call.stream?.getTracks().forEach((track) => track.stop());
    if (notify && call.socket.connected) call.socket.emit('end_call', { callId: call.id });
    setLocalStream(null);
    setRemoteStream(null);
    setIncomingCallData(null);
    setCallStatus('idle');
    setCallError(error);
  }, []);

  const beginCall = useCallback((socket, id, incoming = null) => {
    const call = { socket, id, incoming, localCandidates: [], remoteCandidates: [] };
    callRef.current = call;
    call.timer = setTimeout(() => finishCall(call, true, 'The call could not connect in time.'), SETUP_TIMEOUT);
    setCallError('');
    setIncomingCallData(incoming);
    setCallStatus(incoming ? 'receiving' : 'calling');
    return call;
  }, [finishCall]);

  useEffect(() => {
    if (!socket) return;

    function matchingCall(callId) {
      const call = callRef.current;
      return call?.socket === socket && call.id === callId ? call : null;
    }

    function handleIncomingCall(data) {
      if (callRef.current) return;
      beginCall(socket, data.callId, data);
    }

    async function handleCallAccepted({ callId, answer }) {
      const call = matchingCall(callId);
      if (!call?.pc || call.incoming) return;
      try {
        await call.pc.setRemoteDescription(answer);
        if (callRef.current !== call) return;
        releaseRemoteCandidates(call);
        setCallStatus('active');
      } catch {
        finishCall(call, true, 'Could not establish the call.');
      }
    }

    function handleReceiveIceCandidate({ callId, candidate }) {
      const call = matchingCall(callId);
      if (!call) return;
      if (call.pc?.remoteDescription) addCandidate(call.pc, candidate);
      else call.remoteCandidates.push(candidate);
    }

    function handleCallEnded({ callId, reason }) {
      const call = matchingCall(callId);
      if (!call) return;
      const error = reason === 'timeout' && call.incoming ? '' : CALL_ERRORS[reason];
      finishCall(call, false, error);
    }

    function handleDisconnect() {
      if (callRef.current?.socket === socket) finishCall(callRef.current, false, 'The call disconnected.');
    }

    socket.on('incoming_call', handleIncomingCall);
    socket.on('call_accepted', handleCallAccepted);
    socket.on('receive_ice_candidate', handleReceiveIceCandidate);
    socket.on('call_ended', handleCallEnded);
    socket.on('disconnect', handleDisconnect);
    return () => {
      socket.off('incoming_call', handleIncomingCall);
      socket.off('call_accepted', handleCallAccepted);
      socket.off('receive_ice_candidate', handleReceiveIceCandidate);
      socket.off('call_ended', handleCallEnded);
      socket.off('disconnect', handleDisconnect);
      if (callRef.current?.socket === socket) finishCall(callRef.current, true);
    };
  }, [socket, beginCall, finishCall]);

  async function setupPeerConnection(call, video) {
    const config = await fetch(`${apiUrl}/api/rtc/ice-servers`, {
      ...authConfig(),
      signal: AbortSignal.timeout(SIGNAL_TIMEOUT),
    });
    if (!config.ok) throw new Error('Call network configuration is unavailable.');
    const iceServers = await config.json();
    if (callRef.current !== call) return null;
    const stream = await navigator.mediaDevices.getUserMedia({ video, audio: true });
    if (callRef.current !== call) {
      stream.getTracks().forEach((track) => track.stop());
      return null;
    }
    call.stream = stream;
    setLocalStream(stream);
    const pc = new RTCPeerConnection({ iceServers });
    call.pc = pc;
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || callRef.current !== call) return;
      if (call.signalingReady) relayCandidate(call, candidate);
      else call.localCandidates.push(candidate);
    };
    pc.ontrack = ({ streams }) => {
      if (callRef.current === call) setRemoteStream(streams[0]);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') clearTimeout(call.timer);
      if (pc.connectionState === 'failed') {
        finishCall(call, true, 'The media connection failed. Try again on another network.');
      }
    };
    return pc;
  }

  async function startCall(videoEnabled = true) {
    if (!room || !socket?.connected || !user || callRef.current) return;
    const call = beginCall(socket, globalThis.crypto.randomUUID());
    try {
      const pc = await setupPeerConnection(call, videoEnabled);
      if (!pc) return;
      await pc.setLocalDescription(await pc.createOffer());
      if (callRef.current !== call) return;
      const result = await socket.timeout(SIGNAL_TIMEOUT).emitWithAck('call_user', {
        callId: call.id, room, offer: pc.localDescription, type: videoEnabled ? 'video' : 'audio',
      });
      if (callRef.current !== call) return;
      if (!result?.ok) {
        finishCall(call, false, CALL_ERRORS[result?.reason] ?? 'Could not reach this contact.');
        return;
      }
      releaseCandidates(call);
    } catch {
      finishCall(call, true, 'Could not start the call. Check camera and microphone permissions.');
    }
  }

  async function acceptCall() {
    const call = callRef.current;
    if (!call?.incoming || !call.socket.connected || call.accepting) return;
    call.accepting = true;
    setCallStatus('calling');
    try {
      const pc = await setupPeerConnection(call, call.incoming.type === 'video');
      if (!pc) return;
      await pc.setRemoteDescription(call.incoming.offer);
      if (callRef.current !== call) return;
      releaseRemoteCandidates(call);
      await pc.setLocalDescription(await pc.createAnswer());
      if (callRef.current !== call) return;
      const result = await call.socket.timeout(SIGNAL_TIMEOUT).emitWithAck('answer_call', {
        callId: call.id, answer: pc.localDescription,
      });
      if (callRef.current !== call) return;
      if (!result?.ok) {
        finishCall(call, false, 'The call is no longer available.');
        return;
      }
      releaseCandidates(call);
      setCallStatus('active');
    } catch {
      finishCall(call, true, 'Could not accept the call. Check camera and microphone permissions.');
    }
  }

  const endCallNetwork = () => finishCall(callRef.current, true);

  return { callStatus, callError, incomingCallData, localStream, remoteStream, startCall, acceptCall, endCallNetwork };
};
