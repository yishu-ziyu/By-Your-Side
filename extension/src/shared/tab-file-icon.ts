import { createElement as icon, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, Presentation } from "lucide";
import type { TabFileKind } from "../../../shared/tab-icon.js";

const FILE_ICON: Record<TabFileKind, Parameters<typeof icon>[0]> = {
  pdf: FileText,
  doc: FileText,
  sheet: FileSpreadsheet,
  slide: Presentation,
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  archive: FileArchive,
  code: FileCode,
};

export function createTabFileIcon(kind: TabFileKind, size = 11.5): SVGElement {
  return icon(FILE_ICON[kind], { width: size, height: size, "stroke-width": 2.1, "aria-hidden": "true" });
}
