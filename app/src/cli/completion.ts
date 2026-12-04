import { LogCompressionPreference } from "../core/diagnostics/diagnostic-contract.mjs";
import { type Command, type Option } from "commander";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { projectField, projectOptionKeys } from "../core/configuration/config-schema.js";
import {
  localUserOptionKeys,
  userDevelopmentBuilders,
  userDevelopmentWorkspaces,
  userOptions,
} from "../core/configuration/user-config.js";
import { PreparationStore } from "../core/execution/environments/managed/managed-contract.mjs";
import { writeAtomic } from "../core/runtime/file-publication.mjs";
import { ownedPath } from "../core/runtime/paths.js";
import { userDirectory } from "../core/storage/storage.js";

export const completionShells = ["bash", "zsh", "fish", "powershell"];

export function detectedCompletionShell(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): string | undefined {
  const shell = basename(env.SHELL ?? "").replace(/\.exe$/i, "");
  if (["bash", "zsh", "fish"].includes(shell)) return shell;
  if (["pwsh", "powershell"].includes(shell) || platform === "win32") return "powershell";
  return undefined;
}

/** Inspect the parser model without loading project settings, installing tools, or running commands. */
export function completionCandidates(program: Command, words: string[]): string[] {
  let command = program;
  let pending: Option | undefined;
  let scope: string | undefined;
  const arguments_: string[] = [];
  const prefix = words.at(-1) ?? "";
  for (const word of words.slice(0, -1)) {
    if (word === "--") return [];
    if (pending) {
      if (pending.long === "--scope") scope = word;
      pending = undefined;
      continue;
    }
    const option = command
      .createHelp()
      .visibleOptions(command)
      .find((candidate) => candidate.long === word.split("=")[0] || candidate.short === word);
    if (option) {
      if (option.long === "--scope" && word.includes("=")) scope = word.slice(word.indexOf("=") + 1);
      if ((option.required || option.optional) && !word.includes("=")) pending = option;
      continue;
    }
    const child = command
      .createHelp()
      .visibleCommands(command)
      .find((candidate) => candidate.name() === word || candidate.aliases().includes(word));
    if (child) {
      command = child;
      arguments_.length = 0;
    } else arguments_.push(word);
  }
  if (pending) return (pending.argChoices ?? []).filter((value) => value.startsWith(prefix));
  if (prefix.includes("=")) {
    const [name = "", value = ""] = prefix.split("=");
    const option = command.options.find((candidate) => candidate.long === name);
    return (option?.argChoices ?? []).filter((choice) => choice.startsWith(value)).map((choice) => `${name}=${choice}`);
  }
  let values: string[] = [];
  if (command.parent?.name() === "config") {
    if (!arguments_.length)
      values =
        scope === "global"
          ? Object.keys(userOptions)
          : scope === "project"
            ? projectOptionKeys
            : scope === "local"
              ? [...localUserOptionKeys, "checks.environment", "development.profile", "development.workspace"]
              : [...Object.keys(userOptions), ...projectOptionKeys, "development.profile", "development.workspace"];
    else if (
      command.name() === "set" &&
      arguments_.length === 1 &&
      Object.entries(userOptions).find(([key]) => key === arguments_[0])?.[1].type === "boolean"
    )
      values = ["true", "false"];
    else if (command.name() === "set" && arguments_.length === 1) {
      const key = arguments_[0] ?? "";
      const option = Object.entries(userOptions).find(([name]) => name === key)?.[1];
      values =
        option?.type === "log-compression"
          ? Object.values(LogCompressionPreference)
          : option?.type === "preparation-store"
            ? Object.values(PreparationStore)
            : key === "development.builder"
              ? [...userDevelopmentBuilders]
              : key === "development.workspace"
                ? [...userDevelopmentWorkspaces]
                : (projectField(key)?.choices ?? []);
    }
    if (scope === "local" && arguments_[0] === "checks.environment")
      values = values.filter((value) => value !== "nix-docker");
  } else if ((command.name() === "completion" || command.parent?.name() === "completion") && !arguments_.length)
    values = completionShells;
  else values = command.registeredArguments[arguments_.length]?.argChoices ?? [];
  const options = command
    .createHelp()
    .visibleOptions(command)
    .flatMap((option) => [option.short, option.long].filter((value): value is string => !!value));
  const children = arguments_.length
    ? []
    : command
        .createHelp()
        .visibleCommands(command)
        .map((child) => child.name());
  return [...new Set(prefix.startsWith("-") ? options : [...children, ...values])]
    .filter((value) => value.startsWith(prefix))
    .sort();
}

/** Install an owned completion file, preserving shell startup files and unrelated completions. */
export function installCompletion(shell: string, directory?: string): string {
  const marker = "# Generated by Workbench; regenerate with workbench completion install.\n";
  const script = completionScript(shell, true);
  // compinit discovers an autoloadable function only when #compdef is its first line.
  const body =
    shell === "zsh" ? "#compdef workbench\n" + marker + script.replace(/^#compdef workbench\n/, "") : marker + script;
  const names: Record<string, string> = {
    bash: "workbench",
    zsh: "_workbench",
    fish: "workbench.fish",
    powershell: "workbench.ps1",
  };
  const defaults: Record<string, string> = {
    bash: join(dirname(userDirectory("data")), "bash-completion/completions"),
    zsh: join(userDirectory("data"), "completions/zsh"),
    fish: join(dirname(userDirectory("config")), "fish/completions"),
    powershell: join(userDirectory("config"), "completions"),
  };
  const targetDirectory = directory === undefined ? defaults[shell] : resolve(directory);
  if (!targetDirectory || !isAbsolute(targetDirectory))
    throw new Error("completion installation requires an absolute directory");
  const path = join(targetDirectory, names[shell] ?? "");
  const anchor = parse(path).root;
  ownedPath(anchor, relative(anchor, path).replaceAll("\\", "/"));
  if (existsSync(path)) {
    const existing = readFileSync(path, "utf8");
    if (!existing.startsWith(marker) && !existing.startsWith("#compdef workbench\n" + marker))
      throw new Error(`${path}: refusing to replace an unrelated completion file`);
  }
  mkdirSync(targetDirectory, { recursive: true });
  writeAtomic(path, body);
  console.log(`Installed ${shell} completion: ${path}`);
  if (shell === "zsh") console.log(`Add ${JSON.stringify(targetDirectory)} to fpath before compinit.`);
  else if (shell === "powershell") console.log(`Load it from your profile with: . ${JSON.stringify(path)}`);
  else if (shell === "bash")
    console.log(
      directory === undefined && process.platform === "linux"
        ? "Bash-completion loads this file on demand; open a new shell or source it in the current shell."
        : `Load this file from your Bash startup configuration: ${path}`,
    );
  else if (directory !== undefined || process.platform !== "linux")
    console.log(`Load this file in your ${shell} startup configuration.`);
  return path;
}

export function completionScript(shell: string, autoload = false): string {
  switch (shell) {
    case "bash":
      return `_workbench_complete() {
  local candidate
  COMPREPLY=()
  while IFS= read -r candidate; do COMPREPLY+=("$candidate"); done < <(command workbench complete -- "\${COMP_WORDS[@]:1:COMP_CWORD}" 2>/dev/null)
}
complete -o default -F _workbench_complete workbench
`;
    case "zsh": {
      const body = `  local -a candidates
  candidates=("\${(@f)$(command workbench complete -- "\${words[@]:1:$((CURRENT-1))}" 2>/dev/null)}")
  if [[ -n "\${candidates[1]-}" ]]; then compadd -- "\${candidates[@]}"; else _files; fi
`;
      return (
        "#compdef workbench\n" +
        (autoload ? body : `_workbench_complete() {\n${body}}\ncompdef _workbench_complete workbench\n`)
      );
    }
    case "fish":
      return `function __workbench_candidates
  set -l tokens (commandline -opc)
  set -l current (commandline -ct)
  command workbench complete -- $tokens[2..-1] "$current" 2>/dev/null
end
complete -c workbench -a '(__workbench_candidates)'
`;
    case "powershell":
      return `Register-ArgumentCompleter -Native -CommandName workbench -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $words = @($commandAst.CommandElements | Select-Object -Skip 1 | Where-Object { $_.Extent.StartOffset -lt $cursorPosition } | ForEach-Object {
    if ($_ -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $_.Value } else { $_.Extent.Text }
  })
  $completeOptions = @()
  if ($wordToComplete -eq '') { $completeOptions += '--empty' } else { $words[-1] = $wordToComplete }
  workbench complete @completeOptions -- @words 2>$null | ForEach-Object {
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }
}
`;
    default:
      throw new Error(`completion shell must be ${completionShells.join(", ")}`);
  }
}
