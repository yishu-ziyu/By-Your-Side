import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyNetworkLifecycle,
  clearNetworkDisplay,
  createNetworkLifecycle,
  idleObservation,
  markCaptureDetached,
  markCaptureEnabled,
  markCaptureGap,
  networkEventToUpdate,
} from "../../../shared/network.js";
import {
  applyMutableNetworkUpdate,
  clearMutableNetworkDisplay,
  createMutableNetworkLifecycle,
  markMutableCaptureDetached,
  markMutableCaptureEnabled,
  markMutableCaptureGap,
  snapshotMutableIdle,
  snapshotMutableNetworkRing,
} from "./network-log.js";

test("network-log: 可变 O(1) 环形缓冲与 shared/network.ts 不可变生命周期 100% 语义等价", () => {
  let ref = createNetworkLifecycle();
  const fast = createMutableNetworkLifecycle();

  ref = markCaptureEnabled(ref, { mode: "late", now: 100 });
  markMutableCaptureEnabled(fast, { mode: "late", now: 100 });
  assert.deepEqual(snapshotMutableIdle(fast), idleObservation(ref));

  const events: Array<{ method: string; params: Record<string, unknown>; now: number }> = [];
  let now = 200;

  events.push({
    method: "Network.requestWillBeSent",
    params: { requestId: "doc-1", request: { url: "https://spa.example.com/", method: "GET" }, type: "Document", timestamp: 0.2 },
    now: now++,
  });
  events.push({
    method: "Network.requestWillBeSent",
    params: { requestId: "ws-1", request: { url: "https://spa.example.com/ws", method: "GET" }, type: "WebSocket", timestamp: 0.25 },
    now: now++,
  });
  events.push({
    method: "Network.requestWillBeSent",
    params: { requestId: "sse-1", request: { url: "https://spa.example.com/events", method: "GET" }, type: "EventSource", timestamp: 0.26 },
    now: now++,
  });

  for (let i = 0; i < 450; i += 1) {
    const id = `req-${i}`;
    events.push({
      method: "Network.requestWillBeSent",
      params: { requestId: id, request: { url: `https://api.example.com/v1/${i}`, method: i % 3 === 0 ? "POST" : "GET" }, type: i % 2 === 0 ? "Fetch" : "XHR", timestamp: now / 1000 },
      now: now++,
    });

    if (i % 15 === 0) {
      events.push({
        method: "Network.responseReceived",
        params: { requestId: id, response: { status: 302, mimeType: "text/html" } },
        now: now++,
      });
      events.push({
        method: "Network.requestWillBeSent",
        params: { requestId: id, request: { url: `https://api.example.com/v2/${i}`, method: "GET" }, type: "Fetch", timestamp: now / 1000 },
        now: now++,
      });
    }

    events.push({
      method: "Network.responseReceived",
      params: { requestId: id, response: { status: 200, mimeType: "application/json; charset=utf-8", fromDiskCache: i % 7 === 0 } },
      now: now++,
    });

    if (i < 240 || i % 2 === 0) {
      events.push({
        method: i % 11 === 0 ? "Network.loadingFailed" : "Network.loadingFinished",
        params: i % 11 === 0
          ? { requestId: id, errorText: "net::ERR_ABORTED", canceled: true, timestamp: now / 1000 }
          : { requestId: id, encodedDataLength: 1024 + i, timestamp: now / 1000 },
        now: now++,
      });
    }
  }

  for (const event of events) {
    const update = networkEventToUpdate(event.method, event.params, event.now)!;
    ref = applyNetworkLifecycle(ref, update, event.now);
    applyMutableNetworkUpdate(fast, update, event.now);
  }

  assert.deepEqual(snapshotMutableNetworkRing(fast), ref.ring);
  assert.deepEqual(snapshotMutableIdle(fast), idleObservation(ref));
  assert.equal(fast.integrity, "ok");

  const ringSnapshotBeforeClear = snapshotMutableNetworkRing(fast);
  const clearedCount = clearMutableNetworkDisplay(fast, now + 10);
  ref = clearNetworkDisplay(ref, now + 10);
  assert.equal(clearedCount, 300);
  assert.equal(ringSnapshotBeforeClear.entries.length, 300);
  assert.deepEqual(snapshotMutableNetworkRing(fast), ref.ring);
  assert.deepEqual(snapshotMutableIdle(fast), idleObservation(ref));

  ref = markCaptureGap(ref, now + 20);
  markMutableCaptureGap(fast, now + 20);
  assert.deepEqual(snapshotMutableIdle(fast), idleObservation(ref));

  ref = markCaptureDetached(ref, now + 30);
  markMutableCaptureDetached(fast, now + 30);
  assert.deepEqual(snapshotMutableIdle(fast), idleObservation(ref));
});
