import type {
  BuiltinPipeHookName,
  PaperPiEventMap,
  PipeHookName,
} from "../sdk/index.ts";

type EventListener<T = unknown> = (payload: T) => Promise<void> | void;
type PipeTransform<T = unknown> = (payload: T) => Promise<T | void> | T | void;
type AnyPipeTransform = (payload: never) => Promise<unknown> | unknown;

export class EventBus {
  private listeners = new Map<string, Set<EventListener>>();
  private pipes = new Map<string, AnyPipeTransform[]>();

  on<K extends keyof PaperPiEventMap>(
    event: K,
    handler: EventListener<PaperPiEventMap[K]>,
  ): () => void {
    const key = String(event);
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    const wrapped = handler as EventListener;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
      if (set?.size === 0) {
        this.listeners.delete(key);
      }
    };
  }

  async emit<K extends keyof PaperPiEventMap>(
    event: K,
    payload: PaperPiEventMap[K],
  ): Promise<void> {
    const key = String(event);
    const set = this.listeners.get(key);
    if (!set || set.size === 0) return;

    for (const listener of [...set]) {
      try {
        await listener(payload);
      } catch (err) {
        console.error(`[event-bus] listener error for "${key}":`, err);
      }
    }
  }

  pipe<K extends BuiltinPipeHookName>(
    hook: K,
    handler: PipeTransform<PaperPiEventMap[K]>,
  ): () => void;
  pipe<T = unknown>(
    hook: `${string}:${string}`,
    handler: PipeTransform<T>,
  ): () => void;
  pipe(
    hook: PipeHookName,
    handler: AnyPipeTransform,
  ): () => void {
    const key = String(hook);
    let list = this.pipes.get(key);
    if (!list) {
      list = [];
      this.pipes.set(key, list);
    }
    list.push(handler);
    return () => {
      const current = this.pipes.get(key);
      if (!current) return;
      const idx = current.indexOf(handler);
      if (idx !== -1) current.splice(idx, 1);
      if (current.length === 0) this.pipes.delete(key);
    };
  }

  runPipe<K extends BuiltinPipeHookName>(
    hook: K,
    initialPayload: PaperPiEventMap[K],
  ): Promise<PaperPiEventMap[K]>;
  runPipe<T = unknown>(
    hook: `${string}:${string}`,
    initialPayload: T,
  ): Promise<T>;
  async runPipe(
    hook: PipeHookName,
    initialPayload: unknown,
  ): Promise<unknown> {
    const key = String(hook);
    const list = this.pipes.get(key);
    if (!list || list.length === 0) return initialPayload;

    let current = initialPayload;
    for (const transform of [...list]) {
      try {
        const next = await (transform as (p: unknown) => Promise<unknown> | unknown)(current);
        if (next !== undefined) {
          current = next;
        }
      } catch (err) {
        console.error(`[event-bus] pipe error for "${key}":`, err);
      }
    }
    return current;
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  pipeCount(hook: string): number {
    return this.pipes.get(hook)?.length ?? 0;
  }
}
