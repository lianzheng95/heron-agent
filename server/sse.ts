export type ControlPlaneEventType =
  | "connected"
  | "bootstrap_dirty"
  | "task_updated"
  | "inbox_updated"
  | "notification"
  | "automation_updated"
  | "chat_updated"
  | "evolution_updated"
  | "activity_updated"
  | "pet_updated"
  | "system_updated";

export interface ControlPlaneEvent {
  id: number;
  type: ControlPlaneEventType;
  at: string;
  data?: Record<string, unknown>;
}

type Listener = (event: ControlPlaneEvent) => void;

/**
 * Lightweight per-user Server-Sent Events bus.
 *
 * Replaces the 2.5-second full `/api/bootstrap` polling loop: control-plane
 * mutations and background task transitions push fine-grained invalidation or
 * notification payloads to connected Web and Electron clients in real time.
 */
export class ControlEventBus {
  private seq = 0;
  private readonly listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(type: ControlPlaneEventType, data?: Record<string, unknown>): ControlPlaneEvent {
    this.seq += 1;
    const event: ControlPlaneEvent = {
      id: this.seq,
      type,
      at: new Date().toISOString(),
      ...(data ? { data } : {}),
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // never let a broken response stream break control-plane state transitions
      }
    }
    return event;
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }
}
