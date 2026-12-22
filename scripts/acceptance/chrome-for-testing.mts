import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MIN_MAJOR = 155;

const BINARY = "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";

const ROOTS = ["Library/Caches/ms-playwright", ".cache/puppeteer/chrome"].map((path) => join(homedir(), path));

const versionOf = (binary: string) => (/(\d+(?:\.\d+)+)/.exec(execFileSync(binary, ["--version"], { encoding: "utf8" }))?.[1] ?? "0").split(".").map(Number);

export const chromeMajor = (product: string) => Number(/(\d+)\./.exec(product)?.[1] ?? 0);

export function resolveChrome(): string {
  if (process.env.EGO_ACCEPTANCE_CHROME) return process.env.EGO_ACCEPTANCE_CHROME;

  const [newest] = ROOTS.filter((root) => existsSync(root))
    .flatMap((root) => readdirSync(root).map((name) => join(root, name, BINARY)))
    .filter((binary) => existsSync(binary))
    .map((binary) => ({ binary, version: versionOf(binary) }))
    .toSorted((a, b) => a.version.reduce((order, part, i) => order || (b.version[i] ?? 0) - part, 0));

  if (!newest || newest.version[0]! < MIN_MAJOR) throw new Error(`需要 Chrome for Testing ${MIN_MAJOR} 或更新版本（现有最高 ${newest?.version.join(".") ?? "无"}）。安装约 200 MB，先问过用户；已有的浏览器可用 EGO_ACCEPTANCE_CHROME 指定`);

  return newest.binary;
}

const DOWNLOAD_FEATURES = ["OptimizationGuideModelDownloading", "OptimizationGuideOnDeviceModel", "OptimizationHints", "OptimizationHintsFetching", "OptimizationTargetPrediction", "Translate", "MediaRouter"];

const DISABLE_FEATURES = "--disable-features=";

// WHY: 每次验收都用全新资料目录，Chrome 会从头下载组件和本地模型，消耗用户的付费流量；同名 --disable-features 只有最后一个生效，所以并成一个。
export function withoutDownloads(args: string[]): string[] {
  const requested = args.filter((arg) => arg.startsWith(DISABLE_FEATURES)).flatMap((arg) => arg.slice(DISABLE_FEATURES.length).split(","));

  return [
    "--disable-component-update",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-default-apps",
    `${DISABLE_FEATURES}${[...DOWNLOAD_FEATURES, ...requested].join(",")}`,
    ...args.filter((arg) => !arg.startsWith(DISABLE_FEATURES)),
  ];
}
