import type {
  BuiltinPipeHookName,
  PaperPiEventMap,
  PipeHookName,
  PipeRegisterOptions,
  RunPipeOptions,
} from "../sdk/index.ts";

type EventListener<T = unknown> = (payload: T) => Promise<void> | void;
type PipeTransform<T = unknown> = (payload: T) => Promise<T | void> | T | void;
type AnyPipeTransform = (payload: never) => Promise<unknown> | unknown;

interface RegisteredPipeEntry {
  handler: AnyPipeTransform;
  priority: number;
  seq: number;
}

const MAX_DISPATCH_DEPTH = 16;

export class EventBus {
  private listeners = new Map<string, Set<EventListener>>();
  private pipes = new Map<string, RegisteredPipeEntry[]>();
  private pipeSeq = 0;
  private emitDepth = new Map<string, number>();
  private pipeDepth = new Map<string, number>();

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

    const depth = this.emitDepth.get(key) ?? 0;
    if (depth >= MAX_DISPATCH_DEPTH) {
      console.error(
        `[event-bus] Event "${key}" exceeded max re-entrancy depth (${MAX_DISPATCH_DEPTH}); dropping emit.`,
      );
      return;
    }

    this.emitDepth.set(key, depth + 1);
    try {
      for (const listener of [...set]) {
        try {
          await listener(payload);
        } catch (err) {
          console.error(`[event-bus] listener error for "${key}":`, err);
        }
      }
    } finally {
      if (depth === 0) this.emitDepth.delete(key);
      else this.emitDepth.set(key, depth);
    }
  }

  pipe<K extends BuiltinPipeHookName>(
    hook: K,
    handler: PipeTransform<PaperPiEventMap[K]>,
    options?: PipeRegisterOptions,
  ): () => void;
  pipe<T = unknown>(
    hook: `${string}:${string}`,
    handler: PipeTransform<T>,
    options?: PipeRegisterOptions,
  ): () => void;
  pipe(
    hook: PipeHookName,
    handler: AnyPipeTransform,
    options?: PipeRegisterOptions,
  ): () => void {
    const key = String(hook);
    let list = this.pipes.get(key);
    if (!list) {
      list = [];
      this.pipes.set(key, list);
    }
    const priority =
      typeof options?.priority === "number" && Number.isFinite(options.priority)
        ? options.priority
        : 100;
    const entry: RegisteredPipeEntry = {
      handler,
      priority,
      seq: ++this.pipeSeq,
    };
    list.push(entry);
    list.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    return () => {
      const current = this.pipes.get(key);
      if (!current) return;
      const idx = current.indexOf(entry);
      if (idx !== -1) current.splice(idx, 1);
      if (current.length === 0) this.pipes.delete(key);
    };
  }

  runPipe<K extends BuiltinPipeHookName>(
    hook: K,
    initialPayload: PaperPiEventMap[K],
    options?: RunPipeOptions,
  ): Promise<PaperPiEventMap[K]>;
  runPipe<T = unknown>(
    hook: `${string}:${string}`,
    initialPayload: T,
    options?: RunPipeOptions,
  ): Promise<T>;
  async runPipe(
    hook: PipeHookName,
    initialPayload: unknown,
    options?: RunPipeOptions,
  ): Promise<unknown> {
    const key = String(hook);
    const list = this.pipes.get(key);
    if (!list || list.length === 0) return initialPayload;

    const depth = this.pipeDepth.get(key) ?? 0;
    if (depth >= MAX_DISPATCH_DEPTH) {
      const msg = `Pipe "${key}" exceeded max re-entrancy depth (${MAX_DISPATCH_DEPTH})`;
      console.error(`[event-bus] ${msg}`);
      if (options?.failFast) {
        throw new Error(msg);
      }
      return initialPayload;
    }

    this.pipeDepth.set(key, depth + 1);
    let current = initialPayload;
    try {
      for (const entry of [...list]) {
        try {
          const next = await (
            entry.handler as (p: unknown) => Promise<unknown> | unknown
          )(current);
          if (next !== undefined) {
            current = next;
          }
        } catch (err) {
          console.error(`[event-bus] pipe error for "${key}":`, err);
          if (options?.failFast) {
            throw err;
          }
        }
      }
      return current;
    } finally {
      if (depth === 0) this.pipeDepth.delete(key);
      else this.pipeDepth.set(key, depth);
    }
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  pipeCount(hook: string): number {
    return this.pipes.get(hook)?.length ?? 0;
  }
}
