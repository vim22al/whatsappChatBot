import { EventEmitter } from 'node:events';

/** In-process event bus (feeds the live inbox over SSE in milestone 3). */
export type BotEvent =
  | { type: 'message'; clientId: string; contactId: string; messageId: string }
  | { type: 'contact'; clientId: string; contactId: string };

export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(1000);
  }

  emit(event: BotEvent): void {
    this.emitter.emit('event', event);
  }

  subscribe(listener: (event: BotEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => this.emitter.off('event', listener);
  }
}
