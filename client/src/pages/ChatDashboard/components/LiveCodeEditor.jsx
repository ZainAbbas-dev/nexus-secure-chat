import { Terminal, X } from 'lucide-react';
import Editor, { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main.js';
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';
import { useCollaborativeCode } from '../hooks/useCollaborativeCode';

globalThis.MonacoEnvironment = { getWorker: () => new EditorWorker() };
loader.config({ monaco });

export default function LiveCodeEditor({
  socket,
  room,
  isOpen,
  setShowCodeEditor,
}) {
  const { onMount, status } = useCollaborativeCode(socket, room);
  if (!isOpen) return null;

  return (
    <div className="absolute inset-0 bg-dark-900/95 z-40 flex flex-col items-center justify-center backdrop-blur-md px-10 py-6">
      <div className="w-full flex justify-between items-center mb-4">
        <h2 className="text-xl font-bold flex items-center gap-2">
          <Terminal className="h-5 w-5 text-green-400" /> Live Code Editor
        </h2>
        <button type="button" aria-label="Close code editor" onClick={() => setShowCodeEditor(false)} className="bg-gray-800 hover:bg-gray-700 p-2 rounded-full transition">
          <X className="h-5 w-5 text-white" />
        </button>
      </div>
      {status && <p role="status" className="w-full mb-3 text-sm text-gray-300">{status}</p>}
      <div className="flex-1 w-full rounded-2xl overflow-hidden border border-gray-700 shadow-2xl">
        <Editor
          height="100%"
          theme="vs-dark"
          defaultLanguage="javascript"
          onMount={onMount}
          options={{ minimap: { enabled: false }, fontSize: 16, readOnly: Boolean(status) }}
        />
      </div>
    </div>
  );
}
