import {
  networkEventToUpdate,
  type IdleObservation,
  type NetworkCaptureIntegrity,
  type NetworkEntry,
  type NetworkInFlightEntry,
  type NetworkRing,
} from "../../../shared/network.js";

const MAX_TABS = 20;

const NETWORK_CAPACITY = 300;

const NETWORK_IN_FLIGHT_CAPACITY = 200;

type NetworkEventUpdate = NonNullable<ReturnType<typeof networkEventToUpdate>>;

export interface MutableNetworkLifecycle {
  entries: Array<NetworkEntry | undefined>;
  head: number;
  count: number;
  dropped: number;
  byId: Map<string, number>;
  generation: number;
  integrity: NetworkCaptureIntegrity;
  lastActivityAt: number;
  attached: boolean;
  inFlight: Map<string, NetworkInFlightEntry>;
  inFlightCount: number;
  excludedInFlightCount: number;
}

const lifecycles = new Map<number, MutableNetworkLifecycle>();

const enabled = new Set<number>();

let listening = false;

function isIdleExcludedType(resourceType: string): boolean {
  const type = resourceType.toLowerCase();

  return type === "websocket" || type === "eventsource";
}

export function createMutableNetworkLifecycle(): MutableNetworkLifecycle {
  return {
    entries: new Array<NetworkEntry | undefined>(NETWORK_CAPACITY),
    head: 0,
    count: 0,
    dropped: 0,
    byId: new Map(),
    generation: 0,
    integrity: "none",
    lastActivityAt: 0,
    attached: false,
    inFlight: new Map(),
    inFlightCount: 0,
    excludedInFlightCount: 0,
  };
}

function addInFlight(life: MutableNetworkLifecycle, entry: NetworkEntry): void {
  const previous = life.inFlight.get(entry.requestId);

  if (previous) {
    if (previous.excluded) life.excludedInFlightCount -= 1;
    else life.inFlightCount -= 1;
  }

  const excluded = isIdleExcludedType(entry.resourceType);
  life.inFlight.set(entry.requestId, {
    requestId: entry.requestId,
    resourceType: entry.resourceType,
    url: entry.url,
    startedAt: entry.startedAt,
    excluded,
  });

  if (excluded) life.excludedInFlightCount += 1;
  else life.inFlightCount += 1;

  while (life.inFlight.size > NETWORK_IN_FLIGHT_CAPACITY) {
    const oldest = life.inFlight.keys().next().value;

    if (oldest === undefined) break;
    const evicted = life.inFlight.get(oldest);
    life.inFlight.delete(oldest);

    if (evicted) {
      if (evicted.excluded) life.excludedInFlightCount -= 1;
      else life.inFlightCount -= 1;
    }
  }
}

export function applyMutableNetworkUpdate(
  life: MutableNetworkLifecycle,
  update: NetworkEventUpdate,
  now: number = Date.now(),
): void {
  life.lastActivityAt = now;

  if (update.kind === "start") {
    const existingSlot = life.byId.get(update.entry.requestId);

    if (existingSlot !== undefined) {
      const previous = life.entries[existingSlot];

      if (previous) {
        life.entries[existingSlot] = { ...update.entry, redirects: (previous.redirects ?? 0) + 1 };
      }
    } else {
      let slot: number;

      if (life.count === NETWORK_CAPACITY) {
        slot = life.head;
        const evicted = life.entries[slot];

        if (evicted && life.byId.get(evicted.requestId) === slot) life.byId.delete(evicted.requestId);
        life.head = (life.head + 1) % NETWORK_CAPACITY;
        life.dropped += 1;
      } else {
        slot = (life.head + life.count) % NETWORK_CAPACITY;
        life.count += 1;
      }

      life.entries[slot] = update.entry;
      life.byId.set(update.entry.requestId, slot);
    }

    if (life.integrity === "late" && update.entry.resourceType === "document") life.integrity = "ok";
    addInFlight(life, update.entry);

    return;
  }

  const slot = life.byId.get(update.requestId);

  if (slot !== undefined) {
    const existing = life.entries[slot];

    if (existing) life.entries[slot] = { ...existing, ...update.patch };
  }

  if (update.patch.endedTs !== undefined || update.patch.failed !== undefined) {
    const previous = life.inFlight.get(update.requestId);

    if (previous) {
      life.inFlight.delete(update.requestId);

      if (previous.excluded) life.excludedInFlightCount -= 1;
      else life.inFlightCount -= 1;
    }
  }
}

export function snapshotMutableNetworkRing(life: MutableNetworkLifecycle): NetworkRing {
  const entries = new Array<NetworkEntry>(life.count);

  for (let i = 0; i < life.count; i += 1) {
    entries[i] = life.entries[(life.head + i) % NETWORK_CAPACITY]!;
  }

  return { entries, dropped: life.dropped };
}

export function snapshotMutableIdle(life: MutableNetworkLifecycle): IdleObservation {
  return {
    inFlight: life.inFlightCount,
    excludedInFlight: life.excludedInFlightCount,
    lastActivityAt: life.lastActivityAt,
    generation: life.generation,
    integrity: life.integrity,
    attached: life.attached,
  };
}

export function clearMutableNetworkDisplay(life: MutableNetworkLifecycle, now: number = Date.now()): number {
  const cleared = life.count;
  life.entries.fill(undefined);
  life.head = 0;
  life.count = 0;
  life.dropped = 0;
  life.byId.clear();
  life.lastActivityAt = now;

  return cleared;
}

export function markMutableCaptureEnabled(
  life: MutableNetworkLifecycle,
  opts: { mode: "fresh" | "late"; now?: number },
): void {
  if (life.attached && (life.integrity === "ok" || life.integrity === "late")) return;
  life.generation += 1;
  life.integrity = opts.mode === "fresh" ? "ok" : "late";
  life.attached = true;
  life.lastActivityAt = opts.now ?? Date.now();
}

export function markMutableCaptureDetached(life: MutableNetworkLifecycle, now: number = Date.now()): void {
  life.generation += 1;
  life.integrity = "detached";
  life.attached = false;
  life.lastActivityAt = now;
}

export function markMutableCaptureGap(life: MutableNetworkLifecycle, now: number = Date.now()): void {
  life.generation += 1;
  life.integrity = "gap";
  life.lastActivityAt = now;
}

function lifeFor(tabId: number): MutableNetworkLifecycle {
  let life = lifecycles.get(tabId);

  if (!life) {
    life = createMutableNetworkLifecycle();
    lifecycles.set(tabId, life);

    while (lifecycles.size > MAX_TABS) lifecycles.delete(lifecycles.keys().next().value!);
  }

  return life;
}

function listenNetworkEvents(): void {
  if (listening) return;
  const events = chrome.debugger?.onEvent;

  if (!events?.addListener) return;
  listening = true;
  events.addListener((source, method, params) => {
    if (source.tabId == null || !method.startsWith("Network.")) return;
    record(source.tabId, method, (params ?? {}) as Record<string, unknown>);
  });
}

function record(tabId: number, method: string, params: Record<string, unknown>): void {
  const update = networkEventToUpdate(method, params);

  if (!update) return;
  applyMutableNetworkUpdate(lifeFor(tabId), update);
}

export function networkRingFor(tabId: number): NetworkRing | null {
  const life = lifecycles.get(tabId);

  return life ? snapshotMutableNetworkRing(life) : null;
}

export function networkIdleFor(tabId: number): IdleObservation | null {
  const life = lifecycles.get(tabId);

  return life ? snapshotMutableIdle(life) : null;
}

export function clearNetworkRing(tabId: number): number {
  return clearMutableNetworkDisplay(lifeFor(tabId));
}

export async function enableNetworkCapture(tabId: number): Promise<void> {
  listenNetworkEvents();

  if (enabled.has(tabId)) return;
  markMutableCaptureEnabled(lifeFor(tabId), { mode: "late" });
  enabled.add(tabId);

  try {
    await chrome.debugger.sendCommand({ tabId }, "Network.enable");
  } catch {
    enabled.delete(tabId);
    markMutableCaptureGap(lifeFor(tabId));
  }
}

export function noteNetworkCaptureDetached(tabId: number): void {
  enabled.delete(tabId);
  markMutableCaptureDetached(lifeFor(tabId));
}
