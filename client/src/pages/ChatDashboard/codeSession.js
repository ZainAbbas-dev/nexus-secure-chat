import TextOperation from 'ot/lib/text-operation.js';

export class CodeSession {
  text = '';
  generation = null;
  revision = 0;
  ready = false;
  pending = null;
  buffer = null;

  constructor({ submit, onText }) {
    this.submit = submit;
    this.onText = onText;
  }

  get cursor() {
    return { generation: this.generation, revision: this.revision };
  }

  disconnect() {
    this.ready = false;
  }

  synchronize(response) {
    this.disconnect();
    if (Array.isArray(response.operations)) {
      if (response.generation !== this.generation) throw new Error('Shared document changed');
      for (const operation of response.operations) this.applyAccepted(operation);
      if (response.revision !== this.revision) throw new Error('Missing shared document revision');
    } else {
      if (this.pending || this.buffer) throw new Error('Could not restore unconfirmed changes');
      this.generation = response.generation;
      this.revision = response.revision;
      this.text = response.text;
      this.onText(this.text);
    }
    this.ready = true;
    this.sendPending();
  }

  change(changes) {
    if (!this.generation) return;
    const operation = new TextOperation();
    let offset = 0;
    // Monaco reports changes from the end of the previous document to the beginning.
    for (const change of [...changes].reverse()) {
      operation.retain(change.rangeOffset - offset).delete(change.rangeLength).insert(change.text);
      offset = change.rangeOffset + change.rangeLength;
    }
    operation.retain(this.text.length - offset);
    if (operation.isNoop()) return;

    this.text = operation.apply(this.text);
    if (this.pending) {
      this.buffer = this.buffer ? this.buffer.compose(operation) : operation;
    } else {
      this.queue(operation);
      this.sendPending();
    }
  }

  receive(update) {
    if (!this.ready || update.generation !== this.generation) return;
    this.applyAccepted(update);
  }

  applyAccepted(update) {
    if (update.revision <= this.revision) return;
    if (update.revision !== this.revision + 1) throw new Error('Missing shared document revision');

    const operation = TextOperation.fromJSON(update.operation);
    if (this.pending?.id === update.id) {
      if (!this.pending.operation.equals(operation)) throw new Error('Shared edit could not be confirmed');
      this.revision = update.revision;
      this.pending = null;
      if (this.buffer && !this.buffer.isNoop()) this.queue(this.buffer);
      this.buffer = null;
      this.sendPending();
      return;
    }

    let remote = operation;
    if (this.pending) {
      [remote, this.pending.operation] = TextOperation.transform(remote, this.pending.operation);
    }
    if (this.buffer) {
      [remote, this.buffer] = TextOperation.transform(remote, this.buffer);
    }

    this.text = remote.apply(this.text);
    this.revision = update.revision;
    this.onText(this.text, remote);
  }

  queue(operation) {
    // Use random IDs even across reconnects and reopened models.
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    this.pending = { id, operation };
  }

  sendPending() {
    if (!this.ready || !this.pending) return;
    this.submit({
      generation: this.generation,
      baseRevision: this.revision,
      id: this.pending.id,
      operation: this.pending.operation.toJSON(),
    });
  }
}
