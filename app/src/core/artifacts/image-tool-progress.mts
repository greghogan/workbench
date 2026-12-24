/** Only these fields cross a container build's output boundary. */
export type ImageTool = "ruby" | "php" | "perl" | "rakudo" | "erlang" | "ghc";
export type ImageToolPhase = "acquire" | "configure" | "compile" | "install" | "complete";

export function imageToolMarker(tool: ImageTool, phase: ImageToolPhase): string {
  return `[workbench-image-tool ${tool} ${phase}]`;
}

export function reportImageTool(tool: ImageTool, phase: ImageToolPhase): void {
  if (process.env.WORKBENCH_IMAGE_TOOL_PROGRESS === "1") process.stderr.write(imageToolMarker(tool, phase) + "\n");
}

/** A marker can span pipe chunks. Retain at most one marker's worth of the preceding chunk. */
export function imageToolReader(report: (tool: ImageTool, phase: ImageToolPhase) => void) {
  let tail = "";
  return (chunk: string) => {
    const text = tail + chunk;
    for (const match of text.matchAll(
      /\[workbench-image-tool (ruby|php|perl|rakudo|erlang|ghc) (acquire|configure|compile|install|complete)\]/g,
    )) {
      if (match.index + match[0].length > tail.length) report(match[1] as ImageTool, match[2] as ImageToolPhase);
    }
    tail = text.slice(-48);
  };
}
