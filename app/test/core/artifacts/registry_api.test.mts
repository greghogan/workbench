import { afterEach, expect, test, vi } from "vitest";
import { describeError } from "../../../src/core/diagnostics/diagnostic-errors.mjs";
import { registryRequest } from "../../../src/core/artifacts/registry-api.ts";
import { RegistryProvider } from "../../../src/core/artifacts/registry-management-contract.ts";
import { captureOwnedChild } from "../../../src/core/runtime/owned-child.mjs";
import { acquireCommand } from "../../../src/core/toolchains/acquisition/network-command.mts";
vi.mock("../../../src/core/runtime/owned-child.mjs", async (original) => ({
  ...(await original<typeof import("../../../src/core/runtime/owned-child.mjs")>()),
  captureOwnedChild: vi.fn(),
}));
vi.mock("../../../src/core/toolchains/acquisition/network-command.mts", () => ({ acquireCommand: vi.fn() }));
afterEach(() => vi.resetAllMocks());
test("provider requests pass JSON through stdin and preserve owned cancellation", async () => {
  const controller = new AbortController(),
    finish = Promise.withResolvers<Awaited<ReturnType<typeof captureOwnedChild>>>();
  vi.mocked(captureOwnedChild).mockReturnValue(finish.promise);
  const result = registryRequest(
    { provider: RegistryProvider.GitLab, host: "gitlab.example", project: "group/project" },
    "projects/group%2Fproject/ci/lint",
    { method: "POST", input: { content: "fixture configuration" }, signal: controller.signal },
  );
  const settings = vi.mocked(captureOwnedChild).mock.calls[0]?.[2];
  expect(acquireCommand).not.toHaveBeenCalled();
  expect(settings?.input).toBe(JSON.stringify({ content: "fixture configuration" }));
  expect(vi.mocked(captureOwnedChild).mock.calls[0]?.[1]).not.toContain("fixture configuration");
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  expect(settings?.signal.aborted).toBe(true);
  finish.resolve({ pid: 1, status: null, signal: "SIGINT", stdout: "", stderr: "" });
  await rejected;
});
test("query failure retains its cause and empty successful deletions need no JSON body", async () => {
  const management = { provider: RegistryProvider.GHCR, host: "github.com" } as const;
  vi.mocked(acquireCommand).mockRejectedValueOnce(new Error("API access denied"));
  await expect(
    registryRequest(management, "fixture").catch((error: unknown) => describeError(error)),
  ).resolves.toContain("API access denied");
  expect(acquireCommand).toHaveBeenCalledOnce();
  expect(captureOwnedChild).not.toHaveBeenCalled();
  vi.mocked(captureOwnedChild).mockResolvedValueOnce({ pid: 2, status: 0, signal: null, stdout: "", stderr: "" });
  await expect(registryRequest(management, "fixture", { method: "DELETE" })).resolves.toBeUndefined();
  expect(acquireCommand).toHaveBeenCalledOnce();
});

test("malformed API payload diagnostics exclude response contents", async () => {
  vi.mocked(acquireCommand).mockResolvedValue("PRIVATE_RESPONSE_CONTENT");
  const message = await registryRequest({ provider: RegistryProvider.GHCR, host: "github.com" }, "fixture").catch(
    (error: unknown) => describeError(error),
  );
  expect(message).toContain("invalid JSON");
  expect(message).not.toContain("PRIVATE_RESPONSE_CONTENT");
});
