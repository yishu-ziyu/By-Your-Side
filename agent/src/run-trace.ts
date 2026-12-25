import { TraceRecorder } from "../../shared/run-trace-core.js";

export class RunTrace extends TraceRecorder {
  constructor() {
    super(() => ({ prepare: async () => {}, append: async () => {} }));
  }
}
