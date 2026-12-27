import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { JsonlStorage } from "@earendil-works/pi-durable/storage/jsonl";
import { durableDirName } from "../shared/durable-store.js";
import { createOpfsFileSystem } from "./opfs-fs.js";

const fs = createOpfsFileSystem();

export function openDurableStorage(conversationId: string): Promise<JsonlStorage> {
  return JsonlStorage.open(`/pi-durable/${durableDirName(conversationId)}`, fs, BACKGROUND_CONTEXT);
}
