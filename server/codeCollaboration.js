const { randomUUID } = require('node:crypto');
const { TextOperation } = require('ot');

const INITIAL_TEXT = '// Write your code here...';
const MAX_DOCUMENT_LENGTH = 100_000;
const MAX_OPERATION_COMPONENTS = 4096;
const HISTORY_LIMIT = 256;

function readOperation(components) {
  if (!Array.isArray(components) || components.length > MAX_OPERATION_COMPONENTS) return;
  for (const component of components) {
    if (typeof component === 'string') {
      if (component.length > MAX_DOCUMENT_LENGTH || component.includes('\r')) return;
    } else if (!Number.isSafeInteger(component) || component === 0 || Math.abs(component) > MAX_DOCUMENT_LENGTH) {
      return;
    }
  }
  const operation = TextOperation.fromJSON(components);
  if (operation.baseLength <= MAX_DOCUMENT_LENGTH && operation.targetLength <= MAX_DOCUMENT_LENGTH) {
    return operation;
  }
}

function attachCodeCollaboration(io) {
  const documents = new Map();

  io.on('connection', (socket) => {
    const hasRoom = (room) => typeof room === 'string' && room !== socket.id && socket.rooms.has(room);

    socket.on('code_sync', (request, reply) => {
      if (typeof reply !== 'function') return;
      const { room, generation, revision } = request ?? {};
      if (!hasRoom(room)) return reply({ error: 'unavailable' });

      if (!documents.has(room)) {
        documents.set(room, { generation: randomUUID(), text: INITIAL_TEXT, revision: 0, history: [] });
      }
      const document = documents.get(room);
      const firstRetainedRevision = document.revision - document.history.length;
      if (generation === document.generation && Number.isSafeInteger(revision) &&
          revision >= firstRetainedRevision && revision <= document.revision) {
        return reply({
          generation,
          revision: document.revision,
          operations: document.history.slice(revision - firstRetainedRevision).map(({ update }) => update),
        });
      }
      reply({ generation: document.generation, revision: document.revision, text: document.text });
    });

    socket.on('code_operation', (request, callback) => {
      const reply = typeof callback === 'function' ? callback : () => {};
      const { room, generation, id, baseRevision, operation: components } = request ?? {};
      if (!hasRoom(room)) return reply({ error: 'unavailable' });
      const document = documents.get(room);
      if (!document || generation !== document.generation) return reply({ error: 'stale' });
      if (typeof id !== 'string' || !id || id.length > 100 || !Number.isSafeInteger(baseRevision)) {
        return reply({ error: 'invalid' });
      }

      if (document.history.some(({ update }) => update.id === id)) return reply({});
      const firstRetainedRevision = document.revision - document.history.length;
      if (baseRevision < firstRetainedRevision || baseRevision > document.revision) {
        return reply({ error: 'stale' });
      }

      const start = baseRevision - firstRetainedRevision;
      let operation = readOperation(components);
      const baseLength = document.history[start]?.operation.baseLength ?? document.text.length;
      if (!operation || operation.baseLength !== baseLength) return reply({ error: 'invalid' });

      // The operation the server previously accepted takes priority at shared insertion offsets.
      for (const previous of document.history.slice(start)) {
        [, operation] = TextOperation.transform(previous.operation, operation);
      }
      if (operation.targetLength > MAX_DOCUMENT_LENGTH) return reply({ error: 'invalid' });

      document.text = operation.apply(document.text);
      document.revision += 1;
      const update = { room, generation, id, revision: document.revision, operation: operation.toJSON() };
      document.history.push({ operation, update });
      if (document.history.length > HISTORY_LIMIT) document.history.shift();

      io.to(room).emit('code_operation', update);
      reply({});
    });
  });
}

module.exports = { attachCodeCollaboration };
