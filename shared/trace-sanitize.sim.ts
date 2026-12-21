import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { redactDiagnosticJsonlLine, sanitizeTraceForStore } from "./trace-sanitize.js";

describe("trace-sanitize: diagnostic JSONL redaction and URL query/fragment credential scrubbing", () => {
  it("redacts top-level envelope secrets, nested readbacks, URL query/fragment credentials, and userinfo while preserving safe lookalike params", () => {
    const line = JSON.stringify({
      ts: 1700000000,
      session: "sess-1",
      type: "voice_ws",
      token: "env_tok_123",
      apiKey: "sk-abcdefghijklmnop1234",
      endpoint: "https://admin:hunter2@api.example.com/v1?key=ky_111&api_key=ak_222&sig=sg_333&signature=sgn_444&token=tk_555&q=tokenization&monkey=banana&page_token_count=5&keyboard=us",
      redirect: "https://app.example.com/cb#access_token=ya29_frag_secret&state=ok_42",
      screenshot: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA",
      data: {
        readback: { requested: "pin_8899", observed: "pin_8899" },
      },
    });

    const out = redactDiagnosticJsonlLine(line);
    assert.equal(out.endsWith("\n"), true);
    assert.equal(out.slice(0, -1).includes("\n"), false);

    for (const secret of [
      "env_tok_123",
      "sk-abcdefghijklmnop1234",
      "hunter2",
      "ky_111",
      "ak_222",
      "sg_333",
      "sgn_444",
      "tk_555",
      "ya29_frag_secret",
      "iVBORw0KGgoAAAANSUhEUgAAAAUA",
      "pin_8899",
    ]) {
      assert.equal(out.includes(secret), false, `expected secret ${secret} to be scrubbed`);
    }

    const parsed = JSON.parse(out) as Record<string, unknown>;
    assert.equal(parsed.ts, 1700000000);
    assert.equal(parsed.session, "sess-1");
    assert.match(String(parsed.endpoint), /q=tokenization&monkey=banana&page_token_count=5&keyboard=us/);
    assert.match(String(parsed.redirect), /state=ok_42/);
  });

  it("handles hostile __proto__ keys, malformed CRLF lines, arrays, primitives, and store-level URL scrubbing", () => {
    const hostile = '{"__proto__":{"polluted":"sk-1234567890abcdef"},"data":{"secret":"s_9"}}';
    const hostileOut = redactDiagnosticJsonlLine(hostile);
    assert.equal(hostileOut.includes("sk-1234567890abcdef"), false);
    assert.equal(hostileOut.includes("s_9"), false);
    assert.equal("polluted" in ({} as Record<string, unknown>), false);

    const malformed = redactDiagnosticJsonlLine("crash Authorization: Bearer raw_crash_tok\r\n");
    assert.equal(malformed.includes("raw_crash_tok"), false);
    assert.equal(malformed.slice(0, -1).includes("\r"), false);
    assert.equal(typeof JSON.parse(malformed), "string");

    assert.equal(JSON.parse(redactDiagnosticJsonlLine("null")), null);
    assert.equal(redactDiagnosticJsonlLine('[{"password":"p_1"}]').includes("p_1"), false);

    const stored = JSON.stringify(
      sanitizeTraceForStore({ url: "https://api.example.com/x?key=short_k1&limit=20" }),
    );
    assert.equal(stored.includes("short_k1"), false);
    assert.equal(stored.includes("limit=20"), true);

    const goalCheckEnvelope = JSON.stringify({
      time: "2026-12-22T00:00:00.000Z",
      type: "goal_check",
      token: "outer_goal_tok",
      data: {
        v: 1,
        checkId: "chk-1",
        promptSha: "sha-1",
        input: '{"typedNotFromUser":["ZQMARK-normal-7431"]}',
        replayInput: { facts: { typedNotFromUser: ["ZQMARK-normal-7431"] } },
        hostFacts: { typedNotFromUser: ["ZQMARK-normal-7431"] },
      },
    });
    const goalCheckOut = redactDiagnosticJsonlLine(goalCheckEnvelope);
    assert.equal(goalCheckOut.includes("outer_goal_tok"), false);
    assert.equal(goalCheckOut.includes("ZQMARK-normal-7431"), false);
  });
});
