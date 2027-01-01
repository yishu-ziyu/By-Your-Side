import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ToolContract, ToolName } from "../../shared/protocol.js";
import { defineTool } from "./define-tool.js";

export type VideoKeyframesCaller = (name: ToolName, params: Record<string, unknown>) => Promise<unknown>;

function formatStamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const tenths = Math.round(safe * 10);
  const frac = tenths % 10;
  const totalSec = Math.floor(tenths / 10);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}.${frac}` : `${mm}:${ss}.${frac}`;
}

export function createVideoKeyframesTool(call: VideoKeyframesCaller): ToolDefinition {
  return defineTool({
    name: "video_keyframes",
    label: "Video keyframes",
    description:
      "Sample evenly spaced keyframes from a <video> element on the working tab across a time range [startSec, endSec] (default 6 frames, max 9) and return a single timestamped Contact Sheet grid image (with MM:SS.s badges) plus exact player state (currentTime, duration, paused, videoWidth/Height), restoring playback position and paused state afterward. Prefer this over repeated pause + screenshot loops when checking video transitions, scenes, or motion over an interval. If cross-origin video pixels cannot be read (SecurityError), returns exact timeline metadata cleanly without failing.",
    parameters: Type.Object({
      tabId: Type.Optional(Type.Number({ description: "Tab to sample without claiming or switching it" })),
      target: Type.Optional(Type.String({ description: "Optional @ref or CSS selector of a <video> element or its player container; omit to pick the main video on the page" })),
      startSec: Type.Optional(Type.Number({ description: "Range start time in seconds (inclusive, clamped to [0, duration])" })),
      endSec: Type.Optional(Type.Number({ description: "Range end time in seconds (inclusive, clamped to [0, duration])" })),
      count: Type.Optional(Type.Number({ description: "Number of frames to sample evenly across [startSec, endSec] (default 6, clamped to 1–9)" })),
    }),
    execute: async (_id, params) => {
      const { imageBase64, ...details } = (await call("video_keyframes", params)) as ToolContract["video_keyframes"]["data"];
      const durationText = details.duration !== null ? formatStamp(details.duration) : "live/unknown";
      const stateText = `${details.paused ? "paused" : "playing"} at ${formatStamp(details.currentTime)} / ${durationText} (${details.videoWidth}x${details.videoHeight}, videos=${details.videoCount})`;
      const rangeText = `${formatStamp(details.range.startSec)}–${formatStamp(details.range.endSec)}`;
      const framesText = details.timestamps.map((t, i) => `#${i + 1} ${formatStamp(t)}`).join(", ");

      if (!imageBase64) {
        const reason = details.note ?? details.degradedReason ?? "contact sheet image unavailable";
        return {
          content: [{
            type: "text" as const,
            text: `Video timeline metadata from tab ${details.tabId} (${details.title || "(untitled)"} — ${details.url}): ${stateText}. Requested range ${rangeText} (${framesText}). Degraded (${details.degradedReason ?? "no_image"}): ${reason}`,
          }],
          details,
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Video keyframes Contact Sheet from tab ${details.tabId} (${details.title || "(untitled)"} — ${details.url}): ${stateText}. Sampled ${details.timestamps.length} frames across ${rangeText} in a ${details.grid.cols}x${details.grid.rows} grid (${details.width ?? 0}x${details.height ?? 0} ${details.mediaType ?? "image/jpeg"}): ${framesText}. Original playback position and paused state were restored.`,
          },
          { type: "image" as const, data: imageBase64, mimeType: details.mediaType ?? "image/jpeg" },
        ],
        details,
      };
    },
  }) as unknown as ToolDefinition;
}
