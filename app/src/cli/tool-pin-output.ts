import { terminalTable } from "../core/diagnostics/terminal-table.js";
import { distributionRoot } from "../core/projects/project-context.js";
import { pinInventory, pinSize } from "../core/toolchains/pin-inventory.js";
import { pinUpstreamLabel, refreshPinUpstream, workbenchUpstreamKey } from "../core/toolchains/pin-upstream.js";

export async function listToolPins(root: string, options: { checkout?: string; tool?: string; json: boolean }) {
  const { tools, issues } = await pinInventory(distributionRoot(root), options);
  const repositories = (tools.find(({ tool }) => tool === "workbench")?.versions ?? []).flatMap(({ repository }) =>
    repository ? [repository] : [],
  );
  const upstream = await refreshPinUpstream([
    ...tools.map(({ tool }) => tool).filter((tool) => tool !== "workbench"),
    ...new Set(repositories.map(workbenchUpstreamKey)),
  ]);
  if (options.json) {
    console.log(JSON.stringify({ tools, issues, upstream }, null, 2));
    return;
  }
  if (!tools.length) console.log("No matching toolchain pins.");
  for (const tool of tools) {
    const name = tool.tool === "workbench" ? "Workbench" : tool.tool;
    console.log(
      `\n${name} · ${String(tool.versions.length)} pins · ${String(tool.projects)} projects · ${pinSize(tool.installedBytes, tool.sizeComplete)}`,
    );
    const lookup = upstream[tool.tool];
    if (lookup) console.log(pinUpstreamLabel(lookup));
    if (lookup && "release" in lookup) console.log(lookup.release.url);
    if (tool.tool === "workbench")
      for (const repository of new Set(repositories)) {
        const observed = upstream[workbenchUpstreamKey(repository)];
        if (observed) console.log(`${repository} · ${pinUpstreamLabel(observed)}`);
        if (observed && "release" in observed) console.log(observed.release.url);
      }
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
