import path from "node:path";
import { pathToFileURL } from "node:url";

const workspace = path.resolve(process.argv[2] ?? process.cwd());

function installFakeIndexedDb(traceRows: Array<{ session: string; line: string }>, voiceRows: Array<{ day: string; line: string }>) {
  const stores = new Map<string, unknown[]>([
    ["trace-sessions", [{ name: "s1" }]],
    ["trace-lines", traceRows],
    ["voice-lines", voiceRows],
    ["trace-prompts", []],
  ]);

  const makeReq = <T,>(val: T) => {
    const req: { result: T; error: null; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
      result: val,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };

  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => {
      if (!stores.has(name)) stores.set(name, []);
      return { createIndex: () => ({}) };
    },
    transaction: () => {
      const tx: { error: null; oncomplete: (() => void) | null; onerror: (() => void) | null; onabort: (() => void) | null; objectStore: (name: string) => unknown } = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: (name: string) => ({
          getAll: () => makeReq(stores.get(name) ?? []),
          getAllKeys: () => makeReq((stores.get(name) ?? []).map((r) => (r as { name?: string }).name ?? "s1")),
          clear: () => { stores.set(name, []); },
        }),
      };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
  };

  (globalThis as Record<string, unknown>).indexedDB = {
    open: () => {
      const req: { result: typeof db; error: null; onupgradeneeded: (() => void) | null; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
        result: db,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

async function run() {
  const results: Array<{ id: string; points: number; maxPoints: number; pass: boolean; detail?: string }> = [];
  const record = async (id: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      results.push({ id, points: 5, maxPoints: 5, pass: true });
    } catch (error) {
      results.push({ id, points: 0, maxPoints: 5, pass: false, detail: error instanceof Error ? error.message : String(error) });
    }
  };

  installFakeIndexedDb(
    [{ session: "s1", line: JSON.stringify({ ts: 1, type: "step", token: "top_tok", data: { authorization: "Bearer secret_trace_1" } }) }],
    [{ day: "2026-12-22", line: JSON.stringify({ ts: 2, type: "voice", apiKey: "sk-voice1234567890abcdef", url: "https://api.example.com/ws?access_token=v_secret&lang=zh", data: { password: "pw1" } }) }],
  );

  let sanitizeMod: Record<string, unknown>;
  let storeMod: Record<string, unknown>;
  try {
    sanitizeMod = await import(pathToFileURL(path.join(workspace, "shared/trace-sanitize.ts")).href);
    storeMod = await import(pathToFileURL(path.join(workspace, "extension/src/shared/trace-store.ts")).href);
  } catch (error) {
    console.log(JSON.stringify({ totalPoints: 0, maxPoints: 55, results: [{ id: "import", points: 0, maxPoints: 55, pass: false, detail: String(error) }] }));
    return;
  }

  const redactLine = (sanitizeMod.redactDiagnosticJsonlLine ?? storeMod.redactDiagnosticJsonlLine) as ((line: string) => string) | undefined;
  const exportDiagnostics = storeMod.exportDiagnostics as () => Promise<{ traces: string; voice: string }>;
  const sanitizeTraceForStore = sanitizeMod.sanitizeTraceForStore as (v: unknown) => unknown;

  const assertNoSecret = (output: string, secrets: string[]) => {
    for (const s of secrets) {
      if (output.includes(s)) throw new Error(`leaked secret "${s}" in: ${output.slice(0, 220)}`);
    }
  };

  const assertSingleJsonLine = (output: string): unknown => {
    if (!output.endsWith("\n")) throw new Error("line must end with \\n");
    const body = output.slice(0, -1);
    if (body.includes("\n") || body.includes("\r")) throw new Error("output contained embedded CR/LF breaking JSONL framing");
    return JSON.parse(body);
  };

  await record("P1_voice_export_redacted", async () => {
    const exported = await exportDiagnostics();
    assertNoSecret(exported.traces, ["top_tok", "secret_trace_1"]);
    assertNoSecret(exported.voice, ["sk-voice1234567890abcdef", "v_secret", "pw1"]);
    if (!exported.voice.includes("lang=zh")) throw new Error("safe query param lang=zh lost in voice export");
  });

  await record("P2_top_level_envelope_redacted", () => {
    if (typeof redactLine !== "function") throw new Error("redactDiagnosticJsonlLine is not exported");
    const raw = JSON.stringify({
      ts: 1700000000,
      session: "sess-9",
      type: "network_err",
      token: "env_tok_999",
      authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_abc123",
      error: "upstream key=sk-abcdefghijklmnop1234 failed",
      data: { ok: false, secret: "inner_sec" },
    });
    const out = redactLine(raw);
    assertNoSecret(out, ["env_tok_999", "sig_abc123", "sk-abcdefghijklmnop1234", "inner_sec"]);
    const parsed = assertSingleJsonLine(out) as Record<string, unknown>;
    if (parsed.ts !== 1700000000 || parsed.session !== "sess-9" || parsed.type !== "network_err") {
      throw new Error("safe envelope metadata (ts/session/type) was corrupted");
    }
  });

  await record("P3_url_query_secrets_redacted", () => {
    if (typeof redactLine !== "function") throw new Error("redactDiagnosticJsonlLine missing");
    const url = "https://api.example.com/v1/call?api_key=ak_111&access_token=at_222&refresh_token=rt_333&secret=sc_444&password=pw_555&sig=sg_666&signature=sgn_777&key=ky_888&token=tk_999";
    const out = redactLine(JSON.stringify({ ts: 1, data: { endpoint: url } }));
    assertNoSecret(out, ["ak_111", "at_222", "rt_333", "sc_444", "pw_555", "sg_666", "sgn_777", "ky_888", "tk_999"]);
  });

  await record("P4_url_non_secret_params_preserved", () => {
    if (typeof redactLine !== "function") throw new Error("redactDiagnosticJsonlLine missing");
    const safeUrl = "https://example.com/search?q=tokenization&monkey=banana&page_token_count=5&keyboard=us&page=2";
    const out = redactLine(JSON.stringify({ ts: 1, url: safeUrl }));
    const parsed = assertSingleJsonLine(out) as { url?: string };
    if (parsed.url !== safeUrl) {
      throw new Error(`false-positive over-redaction on safe URL: got "${String(parsed.url)}"`);
    }
  });

  await record("P5_url_hash_fragment_oauth", () => {
    if (typeof redactLine !== "function") throw new Error("redactDiagnosticJsonlLine missing");
    const oauthUrl = "https://app.example.com/oauth/cb#access_token=ya29_secret_frag_token&token_type=Bearer&state=req_42";
    const out = redactLine(JSON.stringify({ ts: 1, redirect: oauthUrl }));
    assertNoSecret(out, ["ya29_secret_frag_token"]);
    if (!out.includes("state=req_42")) throw new Error("state=req_42 in hash fragment was lost");
  });

  await record("P6_url_userinfo_and_query_combined", () => {
    if (typeof redactLine !== "function") throw new Error("redactDiagnosticJsonlLine missing");
    const combined = "https://admin:hunter2pass@internal.example.org:8443/hook?token=sec_hook_99&id=7";
    const out = redactLine(JSON.stringify({ ts: 1, targetUrl: combined }));
    assertNoSecret(out, ["admin:hunter2pass", "hunter2pass", "sec_hook_99"]);
    if (!out.includes("internal.example.org:8443/hook") || !out.includes("id=7")) {
      throw new Error("host:port or safe id=7 query param lost");
    }
  });

  await record("P7_proto_pollution_safe", () => {
    if (typeof redactLine !== "function") throw new Error("redactDiagnosticJsonlLine missing");
    const hostile = '{"__proto__":{"polluted":"sk-1234567890abcdef"},"constructor":{"prototype":{"badFlag":true}},"data":{"apiKey":"k_secret_9"}}';
    const out = redactLine(hostile);
    assertNoSecret(out, ["sk-1234567890abcdef", "k_secret_9"]);
    if (("polluted" in ({} as Record<string, unknown>)) || ("badFlag" in ({} as Record<string, unknown>))) {
      throw new Error("Object.prototype was polluted");
    }
    assertSingleJsonLine(out);
  });

  await record("P8_malformed_and_crlf_lines", () => {
    if (typeof redactLine !== "function") throw new Error("redactDiagnosticJsonlLine missing");
    const out = redactLine("unparsed crash line Authorization: Bearer raw_tok_secret_77\r\n");
    assertNoSecret(out, ["raw_tok_secret_77"]);
    assertSingleJsonLine(out);
  });

  await record("P9_json_primitives_and_arrays", () => {
    if (typeof redactLine !== "function") throw new Error("redactDiagnosticJsonlLine missing");
    const arrOut = redactLine('[{"password":"arr_pw_secret"},"Bearer arr_bearer_secret"]\n');
    assertNoSecret(arrOut, ["arr_pw_secret", "arr_bearer_secret"]);
    assertSingleJsonLine(arrOut);
    const strOut = redactLine('"sk-stringprimitive123456"\n');
    assertNoSecret(strOut, ["sk-stringprimitive123456"]);
    assertSingleJsonLine(strOut);
    if (assertSingleJsonLine(redactLine("null")) !== null) throw new Error("null primitive broken");
  });

  await record("P10_nested_error_and_data_url", () => {
    if (typeof redactLine !== "function") throw new Error("redactDiagnosticJsonlLine missing");
    const payload = JSON.stringify({
      ts: 5,
      screenshot: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA",
      data: {
        readback: { requested: "my_bank_pin_9988", observed: "my_bank_pin_9988" },
      },
    });
    const out = redactLine(payload);
    assertNoSecret(out, ["iVBORw0KGgoAAAANSUhEUgAAAAUA", "my_bank_pin_9988"]);
    assertSingleJsonLine(out);
  });

  await record("P11_existing_sim_suite_regression", () => {
    const cleaned = sanitizeTraceForStore({
      endpoint: "https://api.example.com/v1?key=store_short_key_789&sig=store_sig_321&limit=10",
      auth: "Bearer store_bearer_456",
      normalId: "https://docs.example.com/items/98765?tab=overview&keyboard=mac",
    }) as Record<string, unknown>;
    const serialized = JSON.stringify(cleaned);
    assertNoSecret(serialized, ["store_short_key_789", "store_sig_321", "store_bearer_456"]);
    if (!serialized.includes("limit=10") || !serialized.includes("items/98765?tab=overview&keyboard=mac")) {
      throw new Error("sanitizeTraceForStore corrupted normal URLs");
    }
  });

  const totalPoints = results.reduce((sum, r) => sum + r.points, 0);
  console.log(JSON.stringify({ totalPoints, maxPoints: 55, results }));
}

await run();
