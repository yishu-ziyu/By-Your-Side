import type { Api, Model } from "@earendil-works/pi-ai";
import { providerConcurrency, thinkingProfile } from "../../../shared/model-capabilities.js";
import type { InprocModelConfig } from "../inproc/shared.js";

export type FastModelSpeed = "fast" | "slow";

export interface RoleBadge {
  text: string;
  tone: "fast" | "warn";
}

export interface RoleHint {
  text: string;
  tone?: "warn";
}

export type ModelResolver = (config: InprocModelConfig) => Model<Api> | null;

export function classifyFastModel(model: Model<Api>): FastModelSpeed {
  const profile = thinkingProfile(model);
  const instant = model.thinkingLevelMap?.minimal === "instant";

  if (!model.reasoning || profile.canDisable || instant || profile.levels.includes("minimal")) return "fast";

  return "slow";
}

function sharesSingleConcurrency(main: InprocModelConfig | null, candidate: InprocModelConfig): boolean {
  return Boolean(main && candidate.provider === main.provider && providerConcurrency(main.provider) === 1);
}

export function fastOptionMeta(model: Model<Api> | null, candidate: InprocModelConfig, main: InprocModelConfig | null): { priority: number; badge: RoleBadge | null } {
  const clash = sharesSingleConcurrency(main, candidate);

  if (!model) return { priority: clash ? 3 : 2, badge: clash ? { text: "单并发", tone: "warn" } : null };
  const speed = classifyFastModel(model);

  if (speed === "fast") {
    return clash
      ? { priority: 1, badge: { text: "单并发", tone: "warn" } }
      : { priority: 0, badge: { text: "快", tone: "fast" } };
  }

  return { priority: clash ? 3 : 2, badge: clash ? { text: "单并发", tone: "warn" } : { text: "需思考", tone: "warn" } };
}

export function backupOptionMeta(
  candidate: InprocModelConfig,
  model: Model<Api> | null,
  main: InprocModelConfig | null,
  mainModel: Model<Api> | null,
): { priority: number; badge: RoleBadge | null } {
  if (main && candidate.provider === main.provider) {
    return { priority: 2, badge: { text: "同服务商", tone: "warn" } };
  }

  const mainSeesImage = !mainModel || thinkingProfile(mainModel).image;

  if (model && !thinkingProfile(model).image && mainSeesImage) {
    return { priority: 1, badge: { text: "不看图", tone: "warn" } };
  }

  return { priority: 0, badge: null };
}

export function describeMainRole(config: InprocModelConfig | null, hasProviders: boolean, model: Model<Api> | null): RoleHint {
  if (!config) {
    return {
      text: hasProviders
        ? "连接已添加，在这里选择主模型。"
        : "还没有连接服务商。在服务商列表里选一家，登录或填好密钥后保存。",
    };
  }

  if (model && !thinkingProfile(model).image) {
    return { text: "负责对话、读页和多步操作。当前模型不能看图，读截图和图片会受限。", tone: "warn" };
  }

  return { text: "负责日常对话、看图读页和多步操作；只配这一项就能用全部功能。" };
}

export function describeFastRole(main: InprocModelConfig | null, fast: InprocModelConfig | null, resolve: ModelResolver): RoleHint {
  const active = fast ?? main;
  const model = active ? resolve(active) : null;
  const mainModel = main ? resolve(main) : null;
  const clash = Boolean(active && sharesSingleConcurrency(main, active));
  const speed = model ? classifyFastModel(model) : null;

  if (clash) {
    return {
      text: fast
        ? "与主模型共用单通道，主任务运行时划词或翻译会排队。建议换成别家的快模型。"
        : "负责划词、翻译、⌘J 改写、核对与记记忆。当前与主模型共用单通道，同时做会排队；建议另选一家快模型。",
      tone: "warn",
    };
  }

  if (fast && speed === "slow") {
    return {
      text: "这个模型每次都要先思考，放这里反而会拖慢划词、翻译和核对。建议换支持关闭思考或即时输出的快模型。",
      tone: "warn",
    };
  }

  if (!fast && speed === "slow") {
    return {
      text: "负责划词、翻译、⌘J 改写、核对与记记忆。当前跟随主模型（每次需先思考），想提速可单选一个真快模型。",
    };
  }

  if (fast && speed === "fast") {
    const fastSeesImage = model ? thinkingProfile(model).image : true;
    const mainSeesImage = mainModel ? thinkingProfile(mainModel).image : false;

    return {
      text: !fastSeesImage && mainSeesImage
        ? "负责划词、翻译、⌘J 改写、核对与记记忆，响应更快；遇到看图会自动切回主模型。"
        : "负责划词、翻译、⌘J 改写、核对与记记忆，响应更快且不占主模型通道。",
    };
  }

  return {
    text: "负责划词、翻译、⌘J 改写、核对与记记忆。主模型较慢或限单并发时，单选一个快模型可明显提速。",
  };
}

export function describeBackupRole(main: InprocModelConfig | null, backup: InprocModelConfig | null, resolve: ModelResolver): RoleHint {
  if (!backup) {
    return { text: "主模型限流或报错时自动接手，会话会发给备用服务商。选另一家服务商才能兜底。" };
  }

  if (main && backup.provider === main.provider) {
    return {
      text: "和主模型是同一家服务商，对方限流或故障时会一起受影响。建议换成另一家服务商。",
      tone: "warn",
    };
  }

  const model = resolve(backup);
  const mainModel = main ? resolve(main) : null;
  const mainSeesImage = !mainModel || thinkingProfile(mainModel).image;

  if (model && !thinkingProfile(model).image && mainSeesImage) {
    return {
      text: "主模型出错时由它接手，会话会发给备用服务商；当前备用模型不能看图，带图任务会受限。",
      tone: "warn",
    };
  }

  return { text: "主模型限流或报错时自动接手，会话会发给备用服务商。" };
}
