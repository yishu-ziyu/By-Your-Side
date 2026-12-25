import { ModelRuntime, resolveCliModel } from "@earendil-works/pi-coding-agent";
import { loadCredential, secretsOf } from "./credentials.mjs";

const rt = await ModelRuntime.create();

let bad = 0;

for (const full of process.argv.slice(2)) {
  const [prov, ...rest] = full.split("/");
  const r = resolveCliModel({ cliProvider: prov, cliModel: rest.join("/"), modelRuntime: rt });

  if (!r.model) { console.log(full, "RESOLVE_FAIL", r.error); bad++; continue; }

  const startedAt = Date.now();
  let secrets: string[] = [];
  const clean = (text: string) => secrets.reduce((out, secret) => out.split(secret).join("***"), text).slice(0, 300);

  try {
    const credential = loadCredential(prov);
    secrets = secretsOf(credential);
    const reply = await rt.completeSimple(r.model, { messages: [{ role: "user", content: "Reply with exactly: OK", timestamp: startedAt }] }, { apiKey: credential.key ?? credential.access, maxTokens: 800 });
    const text = reply.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    const failed = reply.stopReason !== "stop" || !/^\W*OK\W*$/i.test(text);

    if (failed) bad++;
    console.log(full, `api=${r.model.api}`, failed ? "FAIL" : "OK", JSON.stringify(text.slice(0, 40)), `${Date.now() - startedAt}ms`, failed ? `${reply.stopReason} ${clean(reply.errorMessage ?? "")}` : "");
  } catch (error) {
    bad++;
    console.log(full, `api=${r.model.api}`, "FAIL", clean(error instanceof Error ? error.message : String(error)));
  }
}

process.exit(bad ? 1 : 0);
