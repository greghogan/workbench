import { vi } from "vitest";
import * as activity from "../../src/core/execution/checks/host-activity.ts";

/** Hold both host and process memory inputs constant for admission-order tests. */
export function stubCheckMemory(bytes: number): () => void {
  const processMemory = vi.spyOn(process, "availableMemory").mockReturnValue(bytes);
  const hostMemory = vi.spyOn(activity, "sampleMemoryActivity").mockResolvedValue({ availableMemory: bytes });
  return () => {
    processMemory.mockRestore();
    hostMemory.mockRestore();
  };
}
