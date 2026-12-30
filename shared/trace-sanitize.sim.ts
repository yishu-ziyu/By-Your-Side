import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertTransferable, protectedResult } from "./page-transfer.js";
import { cleanHistoryText, redactDiagnosticJsonlLine, redactStoredTrace, sanitizeTrace, sanitizeTraceForStore } from "./trace-sanitize.js";

// WHY: composed here so that no fixture reads like a stored password; none of these was ever a real credential.
const placeholder = (tag: string): string => ["val", tag].join("_");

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

  it("请求头只留说明用途的几项，表格的表头照常保留", () => {
    const trace = {
      args: { headers: { "X-Vendor-Api-Key": "hdr_a1", "Proxy-Authorization": "hdr_b2", sessionid: "hdr_c3", type: "image", source: "hdr_d4", Accept: "application/json" } },
      sent: { headers: [{ name: "X-Custom", value: "hdr_e5" }, { name: "Content-Type", value: "text/plain" }] },
      requestHeaders: { "X-Vendor": "hdr_f6" }, pairs: { headers: [["X-Vendor", "hdr_g7"]] }, raw: { headers: "X-Vendor-Auth: hdr_h8\nAccept: a/b" }, nested: JSON.stringify({ headers: { "X-Vendor-Auth": "hdr_i9" } }),
      table: { headers: ["名称", "价格"], rows: [["茶", "12"]] },
    };

    for (const out of [JSON.stringify(sanitizeTraceForStore(trace)), redactDiagnosticJsonlLine(JSON.stringify(trace))]) {
      assert.doesNotMatch(out, /hdr_/);
      assert.match(out, /application\/json/);
      assert.match(out, /text\/plain/);
      assert.match(out, /名称/);
      assert.match(out, /价格/);
    }
  });

  it("带前缀的字段名、中文字段名和再次序列化的内容按同一套规则隐去", () => {
    const trace = {
      vendorAccessToken: "val_a1", client_secret: "val_b2", "接口密钥": "val_c3", fields: [{ name: "x-auth-token", value: "val_d4" }],
      nested: JSON.stringify(JSON.stringify({ password: placeholder("e5"), note: "保留" })),
      text: "密钥：val_f6\napi key: val_g7\nAuthorization: Basic val_h8\nCookie: a=val_i9; sid=val_j0", digest: 'Authorization: Digest username="u", response="val_k1"',
      newPassword2: placeholder("l2"), csrftoken: placeholder("m3"), passphrase: placeholder("n4"), quoted: JSON.stringify({ password: `ab"${placeholder("o5")}` }),
      hasToken: false, inputTokens: 321, sessionId: "main", monkey: "banana",
    };

    for (const out of [JSON.stringify(sanitizeTraceForStore(trace)), redactDiagnosticJsonlLine(JSON.stringify(trace))]) {
      assert.doesNotMatch(out, /val_/);
      assert.match(out, /保留/);
      assert.match(out, /"hasToken":false/);
      assert.match(out, /"inputTokens":321/);
      assert.match(out, /"sessionId":"main"/);
      assert.match(out, /banana/);
    }
  });

  it("记录里的普通字段、价格和说明不被隐去", () => {
    const plain = { "输出令牌": 1200, "密码强度": "强", target: "Pin tab", text: "固定", price: "输入令牌：128000，每百万 $3", note: "验证码为 6 位，共 16 个活动；密钥：请到控制台自行创建", visible: true, columns: { headers: [{ name: "价格", value: "price", align: "left" }] } };
    assert.deepEqual(JSON.parse(redactDiagnosticJsonlLine(JSON.stringify(plain))), plain);
  });

  it("记录里的数据文字没有要隐去的就原样保留，嵌套很深也能导出", () => {
    const big = `{"keyword":"茶","id":12345678901234567890,"rows":${JSON.stringify(Array.from({ length: 600 }, (_, i) => `第 ${i} 行`))}}`;
    assert.equal((sanitizeTraceForStore({ result: big }) as { result: string }).result, big);
    const deep = "[".repeat(2000) + '"token"' + "]".repeat(2000);
    assert.equal(JSON.parse(redactDiagnosticJsonlLine(JSON.stringify({ text: deep }))).text, "[omitted: nested too deep to check]");
    const page = { header: { title: "价格表" }, pageHeader: "Note: 会议改到周三", headers: { A1: "名称" }, news: "Weekly Digest topic=AI 今天的文章；验证码 2026 年上线" };
    assert.deepEqual(JSON.parse(redactDiagnosticJsonlLine(JSON.stringify(page))), page);
    assert.doesNotMatch(redactDiagnosticJsonlLine(JSON.stringify({ headers: [{ name: "X-V", value: "leak1", enabled: true }, { key: "X-W", value: "leak2" }] })), /leak/);
  });

  it("一行凭据后面还有一行时，两行都隐去", () => {
    for (const next of [`Cookie: sid=${placeholder("p6")}; b=${placeholder("q7")}`, `X-Api-Key: ${placeholder("r8")}`, `password: ${placeholder("s9")}`]) {
      const out = String(redactStoredTrace(`Authorization: ${placeholder("t1")}\n${next}`));
      assert.doesNotMatch(out, /val_/, out);
    }
  });

  it("同一行里接着写的下一项也隐去，带等号结尾的凭据照样整个隐去", () => {
    for (const next of [`Cookie: sid=${placeholder("p6")}`, `X-Api-Key: ${placeholder("r8")}`, `password: ${placeholder("s9")}`]) {
      const line = `Authorization: ${placeholder("t1")} ${next}`;
      for (const out of [String(redactStoredTrace(line)), cleanHistoryText(line)]) assert.doesNotMatch(out, /val_/, out);
    }
    for (const next of [`密码: ${placeholder("k1")}`, `{password: ${placeholder("k2")}}`, `(X-Api-Key: ${placeholder("k3")})`, `x.api_key: ${placeholder("k4")}`, `token = ${placeholder("k5")}`]) {
      const line = `Authorization: ${placeholder("t1")} ${next}`;
      for (const out of [String(redactStoredTrace(line)), cleanHistoryText(line)]) assert.doesNotMatch(out, /val_/, out);
    }
    for (const scheme of ["Basic", "Bearer", "Custom"]) for (const end of ["== 之后重试", "=' https://a.example", "=，重试", "=", " 之后重试"]) {
      const line = `curl -H 'Authorization: ${scheme} ${placeholder("w2")}${end}`;
      for (const out of [String(redactStoredTrace(line)), cleanHistoryText(line)]) assert.doesNotMatch(out, /val_/, out);
    }
  });

  it("记录太长或被截断时，仍按字段名隐去；其余内容不动", () => {
    const filler = "说明文字".repeat(20_000);
    const record = { confirmPassword: placeholder("one"), "安全码": 1234, note: filler, inner: JSON.stringify({ clientSecret: `a"${placeholder("two")}`, title: "保留" }), tokens: 1200 };
    for (const text of [JSON.stringify(record), JSON.stringify(record).slice(0, -1)]) {
      const out = String(redactStoredTrace(text));
      assert.doesNotMatch(out, /val_|1234/);
      assert.ok(out.includes(filler) && out.includes("保留") && out.includes("1200"));
    }
    const started = performance.now();
    for (const piece of ["\\", '"', '\\"', '"a":"', '"token":"\\']) redactStoredTrace("[" + piece.repeat(100_000));
    assert.ok(performance.now() - started < 5_000, `${Math.round(performance.now() - started)} 毫秒`);
  });

  it("说明登录方式的中文句子不会被整句删掉，带引号的参数照样隐去", () => {
    const text = "Authorization：OAuth 授权流程已经配好，订单页还有十二条未处理";
    assert.equal(cleanHistoryText(text), text);
    assert.match(String(redactStoredTrace(text)), /授权流程已经配好，订单页还有十二条未处理/);
    for (const name of ["Token token", "OAuth oauth_token"]) assert.doesNotMatch(cleanHistoryText(`Authorization: ${name}="${placeholder("n7")}" 之后重试`), /val_/);
  });

  it("命令里凭据后面的收尾引号不算参数开头，后面的话和下一个凭据各归各处理", () => {
    const told = `用 curl -H 'Authorization: Basic ${placeholder("c1")}=' https://h.example/orders 导出，然后整理十二条并发给小王`;
    for (const out of [cleanHistoryText(told), String(redactStoredTrace(told))]) {
      assert.doesNotMatch(out, /val_/);
      assert.ok(out.endsWith(" https://h.example/orders 导出，然后整理十二条并发给小王"), out);
    }
    for (const next of ["token", "password", "API_KEY"]) assert.doesNotMatch(cleanHistoryText(`curl -H "Authorization: Basic ${placeholder("c2")}=" --data ${next}="${placeholder("d3")}"`), /val_/);
  });

  it("隐去同一段记录里的密钥时，长编号和小数写法原样保留", () => {
    const text = `{"id":12345678901234567890,"rate":1.50,"输出令牌":2.50,"list":[9007199254740993],"headers":{"X-Vendor":"${placeholder("e1")}"}}`;
    const { result } = sanitizeTraceForStore({ result: text }) as { result: string };
    assert.doesNotMatch(result, /val_/);
    for (const kept of ['"id":12345678901234567890', '"rate":1.50', '"输出令牌":2.50', "[9007199254740993]"]) assert.ok(result.includes(kept), result);
    assert.ok(redactDiagnosticJsonlLine(JSON.stringify({ text })).includes("12345678901234567890"));
    assert.equal(cleanHistoryText(`Authorization: Basic ${placeholder("f2")}='，然后整理十二条`), "Authorization: [redacted]'，然后整理十二条");
  });

  it("句子里提到 Cookie 时只隐去它的值，后面的话留着；一行里的几个值都隐去", () => {
    for (const mark of ["，", " ", "。"]) assert.equal(cleanHistoryText(`用 Cookie: sid=${placeholder("g1")}${mark}打开订单页导出十二条并发给小王`), `用 Cookie: [redacted]${mark}打开订单页导出十二条并发给小王`);
    const line = `Set-Cookie: sid=${placeholder("h2")}; Path=/; HttpOnly; theme=${placeholder("j3")}==; Secure; b=${placeholder("k4")}`;
    const more = ["a=1,2", "Expires=Wed, 09 Jun 2027 10:18:14 GMT", "a=1; flag", "AMCV_1%40AdobeOrg=1", "items[]=1"].map(first => `Cookie: x=1; ${first}; sid=${placeholder("m5")}`);
    for (const text of [line, ...more, `Cookie: AMCV_1%40AdobeOrg=1; sid=${placeholder("n6")}`]) for (const out of [cleanHistoryText(text), String(redactStoredTrace(text))]) assert.doesNotMatch(out, /val_/, out);
    assert.match(cleanHistoryText(`Cookie: sid=${placeholder("p7")}; then open the orders page`), /then open the orders page/);
  });

  it("命令里的 Digest 参数整组隐去，网址和后面的要求留着", () => {
    const told = `用 curl -H 'Authorization: Digest username="${placeholder("q8")}", realm="a, b", uri=/x, qop=auth, response="${placeholder("r9")}"' https://shop.example/orders 导出十二条并发给小王`;
    for (const out of [cleanHistoryText(told), String(redactStoredTrace(told))]) {
      assert.doesNotMatch(out, /val_/, out);
      assert.ok(out.endsWith("https://shop.example/orders 导出十二条并发给小王"), out);
    }
    assert.doesNotMatch(cleanHistoryText(`Digest username="CORP\\u", response="${placeholder("u3")}"`), /val_/);
    const nested = JSON.stringify({ note: `Digest username="${placeholder("s1")}",response="${placeholder("t2")}"` });
    assert.doesNotMatch(cleanHistoryText(nested), /val_/);
  });

  it("包了几层的记录隐去后仍是几层，按原来的办法读得出来", () => {
    const wrapped = JSON.stringify(JSON.stringify({ headers: { "X-Vendor": placeholder("v4") }, rows: [1, 2] }));
    const { result } = sanitizeTraceForStore({ result: wrapped }) as { result: string };
    assert.deepEqual(JSON.parse(JSON.parse(result) as string), { headers: { "X-Vendor": "[redacted]" }, rows: [1, 2] });
  });

  it("很长的记录里隐去纯数字的安全码后，整段仍读得出来", () => {
    const record = { note: "x".repeat(64_001), "安全码": 1234, inner: JSON.stringify({ pin: 5678, keep: 1 }), tail: "keep" };
    const out = JSON.parse(String(redactStoredTrace(JSON.stringify(record)))) as typeof record;
    assert.deepEqual([out["安全码"], JSON.parse(out.inner), out.tail], ["[redacted]", { pin: "[redacted]", keep: 1 }, "keep"]);
  });

  it("版本号和日期不当成密钥", () => {
    for (const text of ["整理 token v1.2.3 的变更说明", "验证码 2026-12-31 上线", "密码 2024-10 更新过"]) assert.equal(cleanHistoryText(text), text);
  });

  it("整组请求头里混着中文或特殊名字时，其余照样隐去", () => {
    const sets = [{ "X-Vendor": "hdr_j1", "X-Note": "中文" }, { ":authority": "a.example", "X-Vendor": "hdr_k2" }];
    for (const headers of sets) assert.doesNotMatch(redactDiagnosticJsonlLine(JSON.stringify({ headers })), /hdr_/);
    assert.doesNotMatch(redactDiagnosticJsonlLine(JSON.stringify({ rawHeaders: "GET / HTTP/1.1\nX-Vendor:hdr_l3" })), /hdr_/);
  });

  it("重复内容再长也很快处理完", () => {
    const started = performance.now();
    for (const piece of ["http://" + ":a".repeat(60_000), "eyJ-".repeat(30_000)]) sanitizeTraceForStore({ result: JSON.stringify({ token: "x", body: piece }) });
    sanitizeTraceForStore({ headers: Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`X-${i}-${"n".repeat(2_000)}`, "v"])) });
    assert.ok(performance.now() - started < 4_000, `${Math.round(performance.now() - started)} 毫秒`);
  });

  it("跨页搬运和任务目标沿用原来的规则，不因记录规则变严而受影响", () => {
    for (const text of ["输入令牌：128000", "The secret key: consistency, not talent", "密钥：请到控制台自行创建"]) assert.doesNotThrow(() => assertTransferable(text));
    assert.equal(protectedResult("text", "输入令牌：$3 / 百万"), "输入令牌：$3 / 百万");
    const goal = "把密钥：创建步骤、轮换周期、权限范围，三部分写成表格发到这页末尾";
    assert.equal(sanitizeTrace(goal), goal);
  });

  it("很长的记录也能很快处理完", () => {
    const text = Array.from({ length: 30_000 }, (_, i) => `密码是k${i}xyz`).join("，");
    const started = performance.now();
    assert.doesNotMatch(String(redactStoredTrace(text)), /k29999xyz/);
    assert.ok(performance.now() - started < 5_000);
  });

  it("导出时隐去说出来的密码，不动错误码和普通叙述", () => {
    for (const said of ["密码是一二三四五六", "验证码 884812", "我的密码 say_b2", "My password is say_c3"]) assert.match(String(redactStoredTrace(said)), /\[redacted\]$/, said);
    const out = redactDiagnosticJsonlLine(JSON.stringify({ type: "asr", text: "我的密码是 say_a1，帮我登录", error: "code: ETIMEDOUT", note: "password reset 页面" }));
    assert.doesNotMatch(out, /say_a1/);
    assert.match(out, /帮我登录/);
    assert.match(out, /ETIMEDOUT/);
    assert.match(out, /password reset 页面/);
  });
});
