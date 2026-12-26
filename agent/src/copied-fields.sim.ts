import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { textSha256 } from "../../shared/copied-field.js";
import { CopiedFields } from "./copied-fields.js";
import type { ToolRpc } from "./rpc.js";

test("CopiedFields.check verifies fields concurrently in exact order and preserves overflow marker", async () => {
  const cf = new CopiedFields();
  const sha = await textSha256("unchanged value");
  for (let i = 1; i <= 24; i++) {
    cf.record({ copyProof: { tabId: 1, documentId: "doc-1", backendNodeId: 100 + i, sha256: sha, chars: 15 } }, "s1");
  }
  let inFlight = 0;
  let maxInFlight = 0;
  const rpc = {
    call: async (_name: string, params: Record<string, unknown>) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise(resolve => setTimeout(resolve, 40));
      inFlight -= 1;
      const backendNodeId = Number(String(params.target).slice(1));
      return {
        tabId: params.tabId,
        documentId: "doc-1",
        target: params.target,
        nodeIdentity: { kind: "ax", backendNodeId },
        value: backendNodeId === 105 ? "edited value" : "unchanged value",
      };
    },
  } as unknown as ToolRpc;

  const t0 = performance.now();
  const checks = await cf.check(rpc, "s1", () => true);
  const elapsed = performance.now() - t0;

  assert.equal(checks.length, 24);
  assert.ok(maxInFlight > 1 && maxInFlight <= 12, `bounded concurrency expected (got ${maxInFlight})`);
  assert.ok(elapsed < 450, `parallel check should beat serial 960ms (got ${elapsed.toFixed(1)}ms)`);
  assert.deepEqual(checks.map(item => item.id), Array.from({ length: 24 }, (_, i) => `copy-${i + 1}`));
  assert.equal(checks[4]!.status, "different");
  assert.equal(checks.filter(item => item.status === "same").length, 23);
});

test("CopiedFields.check isolates mid-flight RPC disconnects and keeps order", async () => {
  const cf = new CopiedFields();
  const sha = await textSha256("ok");
  for (let i = 1; i <= 16; i++) {
    cf.record({ copyProof: { tabId: 2, documentId: "doc-2", backendNodeId: 200 + i, sha256: sha, chars: 2 } }, "disc");
  }
  let calls = 0;
  const rpc = {
    call: async (_name: string, params: Record<string, unknown>) => {
      const idx = ++calls;
      await new Promise(resolve => setTimeout(resolve, 10));
      if (idx > 6) throw new Error("Extension is not connected");
      return {
        tabId: params.tabId,
        documentId: "doc-2",
        target: params.target,
        nodeIdentity: { kind: "ax", backendNodeId: Number(String(params.target).slice(1)) },
        value: "ok",
      };
    },
  } as unknown as ToolRpc;

  const checks = await cf.check(rpc, "disc", () => true);
  assert.equal(checks.length, 16);
  assert.deepEqual(checks.map(item => item.id), Array.from({ length: 16 }, (_, i) => `copy-${i + 1}`));
  assert.equal(checks.filter(item => item.status === "same").length, 6);
  assert.equal(checks.filter(item => item.reason === "Extension is not connected").length, 10);
});

test("CopiedFields.check stops dispatching on cancellation and does not rebase mutated proofs", async () => {
  const cf = new CopiedFields();
  const originalSha = await textSha256("before");
  for (let i = 1; i <= 20; i++) {
    cf.record({ copyProof: { tabId: 3, documentId: "doc-3", backendNodeId: 300 + i, sha256: originalSha, chars: 6 } }, "cancel");
  }
  let active = true;
  let dispatched = 0;
  const rpc = {
    call: async (_name: string, params: Record<string, unknown>) => {
      dispatched += 1;
      if (dispatched === 4) active = false;
      await new Promise(resolve => setTimeout(resolve, 15));
      return {
        tabId: params.tabId,
        documentId: "doc-3",
        target: params.target,
        nodeIdentity: { kind: "ax", backendNodeId: Number(String(params.target).slice(1)) },
        value: "after",
      };
    },
  } as unknown as ToolRpc;

  const cancelled = await cf.check(rpc, "cancel", () => active, true);
  assert.equal(cancelled.length, 20);
  assert.ok(cancelled.every(item => item.status === "unknown"));
  assert.ok(cancelled.some(item => item.reason === "request_changed"));

  const verifyRpc = {
    call: async (_name: string, params: Record<string, unknown>) => ({
      tabId: params.tabId,
      documentId: "doc-3",
      target: params.target,
      nodeIdentity: { kind: "ax", backendNodeId: Number(String(params.target).slice(1)) },
      value: "before",
    }),
  } as unknown as ToolRpc;
  const afterVerify = await cf.check(verifyRpc, "cancel", () => true, false);
  assert.ok(afterVerify.every(item => item.status === "same"), "cancelled rebase must not overwrite original sha256");
});
