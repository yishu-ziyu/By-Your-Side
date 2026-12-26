import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const prepared = process.env.BYS_SIM_DIR;
const local = (url) => url?.startsWith(root.href) && !url.includes("/node_modules/");

// WHY: 保留源文件的 URL 和查询参数。用例用 import.meta.url 定位资源，也会用 ?run= 重新加载页面脚本。
registerHooks({
  resolve(specifier, context, next) {
    if (local(context.parentURL) && specifier.startsWith(".") && /\.js(?:[?#]|$)/.test(specifier)) {
      const target = new URL(specifier, context.parentURL);
      if (local(target.href) && !existsSync(target)) {
        target.pathname = target.pathname.slice(0, -3) + ".ts";
        if (!existsSync(target)) target.pathname += "x";
        if (existsSync(target)) return { shortCircuit: true, url: target.href, format: "module" };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (local(url) && /\.(?:tsx?|mts)(?:[?#]|$)/.test(url)) {
      const file = path.relative(fileURLToPath(root), fileURLToPath(url)).replace(/\.(?:tsx?|mts)$/, ".js");
      return { shortCircuit: true, format: "module", source: readFileSync(path.join(prepared, file)) };
    }
    return next(url, context);
  },
});
