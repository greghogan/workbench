import { formatBytes } from "../core/runtime/byte-size.js";
import { terminalTable } from "../core/diagnostics/terminal-table.js";
import { distributionRoot } from "../core/projects/project-context.js";
import { pinInventory } from "../core/toolchains/pin-inventory.js";

export function pinSize(bytes: number, complete: boolean): string {
  return complete ? formatBytes(bytes) : bytes ? `At least ${formatBytes(bytes)}` : "Unknown";
}

export async function listToolPins(root: string, options: { checkout?: string; tool?: string; json: boolean }) {
  const { tools, issues } = await pinInventory(distributionRoot(root), options);
  if (options.json) {
    console.log(JSON.stringify({ tools, issues }, null, 2));
    return;
  }
  if (!tools.length) console.log("No matching toolchain pins.");
  for (const tool of tools) {
    const name = tool.tool === "workbench" ? "Workbench" : tool.tool;
    console.log(
      `\n${name} · ${String(tool.versions.length)} pins · ${String(tool.projects)} projects · ${pinSize(tool.installedBytes, tool.sizeComplete)}`,
    );
    console.log(
      terminalTable(
        tool.tool === "workbench"
          ? ["Version", "Source", "Commit date", "Projects", "Installed size"]
          : ["Pin", "Projects", "Installed size"],
        tool.versions.map((pin) => {
          const consumers = pin.consumers
            .map(({ project, root, profile }) =>
              [project, root === "." ? "" : root, profile].filter(Boolean).join(" / "),
            )
            .join(", ");
          const storage = pin.installations ? pinSize(pin.installedBytes, pin.sizeComplete) : "Not found locally";
          return tool.tool === "workbench"
            ? [
                pin.packageVersion ?? "—",
                `${pin.repository ?? ""}#${pin.pin}`,
                pin.committedAt?.slice(0, 10) ?? "—",
                consumers,
                storage,
              ]
            : [pin.pin, consumers, storage];
        }),
      ),
    );
  }
  for (const issue of issues) console.log(`\nIncomplete inventory: ${issue}`);
}
