import { useCallback, useEffect, useRef, useState } from 'react';
import { CodeSession } from '../codeSession';

const CONNECTING = 'Connecting to the shared editor…';
const RECONNECTING = 'Reconnecting to the shared editor…';
const UNAVAILABLE = 'The shared editor is unavailable.';
const UNSHARED = 'Some edits could not be shared. Copy your changes before leaving.';

function applyRemoteEdit(editor, monaco, operation) {
  const model = editor.getModel();
  const edits = [];
  let offset = 0;
  let start = null;
  let text = '';

  function flush() {
    if (start === null) return;
    edits.push({
      range: monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(offset)),
      text,
    });
    start = null;
    text = '';
  }

  for (const component of operation.toJSON()) {
    if (typeof component === 'number' && component > 0) {
      flush();
      offset += component;
    } else {
      start ??= offset;
      if (typeof component === 'string') text += component;
      else offset -= component;
    }
  }
  flush();
  if (edits.length > 0) {
    model.pushStackElement();
    model.pushEditOperations(editor.getSelections(), edits, () => null);
    model.pushStackElement();
  }
}

export function useCollaborativeCode(socket, room) {
  const [status, setStatus] = useState(CONNECTING);
  const sessionRef = useRef(null);
  const editorRef = useRef(null);
  const applyingRemote = useRef(false);

  useEffect(() => {
    let active = true;
    let syncAttempt = 0;
    let syncing = false;

    const session = new CodeSession({
      submit(request) {
        socket.timeout(5000).emit('code_operation', { room, ...request }, (error, response) => {
          if (!active) return;
          if (response?.error === 'invalid') {
            session.disconnect();
            setStatus(UNSHARED);
          } else if (error || response?.error) {
            synchronize();
          }
        });
      },
      onText(text, operation) {
        const instance = editorRef.current;
        if (!instance) return;
        const { editor, monaco } = instance;
        const model = editor.getModel();
        applyingRemote.current = true;
        try {
          if (operation) applyRemoteEdit(editor, monaco, operation);
          else if (model.getValue() !== text) model.setValue(text);
        } finally {
          applyingRemote.current = false;
        }
      },
    });
    sessionRef.current = session;

    async function synchronize() {
      if (!socket.connected || syncing) return;
      const attempt = ++syncAttempt;
      const isCurrent = () => active && attempt === syncAttempt;
      const requestSync = () => socket.timeout(5000).emitWithAck('code_sync', { room, ...session.cursor });
      syncing = true;
      session.disconnect();
      setStatus(CONNECTING);

      try {
        let response = await requestSync();
        if (!isCurrent()) return;
        if (response.error === 'unavailable') {
          // After reconnect, the chat's asynchronous membership check may still be running.
          const joined = await socket.timeout(5000).emitWithAck('join_room', room);
          if (!isCurrent()) return;
          if (joined?.ok) response = await requestSync();
        }
        if (!isCurrent()) return;
        if (response.error) {
          setStatus(UNAVAILABLE);
          return;
        }
        try {
          session.synchronize(response);
          setStatus('');
        } catch {
          setStatus(UNSHARED);
        }
      } catch {
        if (isCurrent()) setStatus(UNAVAILABLE);
      } finally {
        if (isCurrent()) syncing = false;
      }
    }

    function onDisconnect() {
      syncAttempt += 1;
      syncing = false;
      session.disconnect();
      setStatus(RECONNECTING);
    }

    function onConnectError() {
      setStatus(UNAVAILABLE);
    }

    function onOperation(update) {
      if (update.room !== room) return;
      try {
        session.receive(update);
      } catch {
        synchronize();
      }
    }

    socket.on('connect', synchronize);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.on('code_operation', onOperation);
    synchronize();
    return () => {
      active = false;
      socket.off('connect', synchronize);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('code_operation', onOperation);
      sessionRef.current = null;
    };
  }, [socket, room]);

  const onMount = useCallback((editor, monaco) => {
    const model = editor.getModel();
    const instance = { editor, monaco };
    editorRef.current = instance;
    model.setEOL(monaco.editor.EndOfLineSequence.LF);
    model.updateOptions({ trimAutoWhitespace: false });
    const session = sessionRef.current;
    if (session && model.getValue() !== session.text) model.setValue(session.text);
    const listener = model.onDidChangeContent(({ changes }) => {
      if (!applyingRemote.current) sessionRef.current?.change(changes);
    });
    editor.onDidDispose(() => {
      listener.dispose();
      if (editorRef.current === instance) editorRef.current = null;
    });
  }, []);

  return { onMount, status };
}
