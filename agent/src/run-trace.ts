import { TraceRecorder, type TraceRecorderOptions } from "../../shared/run-trace-core.js";

export class RunTrace extends TraceRecorder {
  constructor(options?: TraceRecorderOptions) {
    super(() => ({ prepare: async () => {}, append: async () => {} }), options);
  }
}
