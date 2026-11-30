import { quote } from "../../toolchains/toolchains.js";
import { failureExcerpt } from "../../diagnostics/failure-excerpt.js";
import { validateCheckControl } from "./check-control.js";
import { checkDetailPrefix, type CheckDetail } from "./check-detail-data.mjs";
import { checkProgressPrefix } from "./check-progress-event.mjs";
import { coverageMetrics } from "./coverage-summary.mjs";
import { safeOutput } from "../../diagnostics/terminal-output.js";
export { checkLogDirectory } from "../../artifacts/builds.js";

/** Coverage deltas and warnings belong to the completed check, never a second table after the gate. */
export function checkDetailLines(detail: CheckDetail): string[] {
  const inline = (value: string) => safeOutput(value).replace(/\s+/g, " ").trim();
  if (detail.kind === "measurement") {
    const memory =
      detail.peakMemoryBytes === undefined
        ? ""
        : `, sampled peak RSS ${String(Math.ceil(detail.peakMemoryBytes / 1024 ** 2))} MiB`;
    return [
      `Command ${(detail.elapsedMs / 1000).toFixed(2)}s, CPU budget ${String(detail.cpuBudget)}${detail.workerCeiling === undefined ? "" : `, worker ceiling ${String(detail.workerCeiling)}`}${memory}`,
    ];
  }
  if (detail.kind === "worker-count") return [];
  if (detail.kind === "tests")
    return [
      `Tests${detail.profiles.length ? " (" + detail.profiles.map(inline).join(", ") + ")" : ""}: ${String(detail.tests)} total, ${String(detail.failures)} failed, ${String(detail.errors)} errors, ${String(detail.skipped)} skipped`,
      ...detail.reasons.map((reason) => "Skipped " + inline(reason)),
    ];
  if (detail.kind === "slow")
    return [
      `SLOW ${detail.scope} ${inline(detail.name)}: ${detail.elapsedSeconds.toFixed(2)}s (soft cap ${String(detail.thresholdSeconds)}s; advisory only)`,
    ];
  if (detail.kind === "coverage-unavailable") return [`Coverage change unavailable: ${inline(detail.reason)}`];
  const metrics = coverageMetrics.flatMap((name) => {
    const current = detail.current[name];
    if (!current) return [];
    const before = detail.baseline?.[name];
    const delta =
      typeof current.pct === "number" && typeof before?.pct === "number"
        ? Math.round((current.pct - before.pct) * 100) / 100
        : undefined;
    return [
      `${name} ${String(current.pct)}${typeof current.pct === "number" ? "%" : ""}${delta === undefined ? " (change unavailable)" : ` (${delta > 0 ? "+" : ""}${delta.toFixed(2)} pp)`}`,
    ];
  });
  return [
    ...(detail.notice ? [inline(detail.notice)] : []),
    `Coverage vs ${inline(detail.revision)}: ${metrics.join("; ")}${detail.baseline ? "" : "; no committed baseline"}`,
  ];
}

/** One progress/logging prelude per session keeps command arguments bounded. */
export const checkLogSubdirectory = (run: string): string => `check-logs/${run}`;

export function checkOutputPrelude(total: number, verbose: boolean, run: string, control?: string): string[] {
  if (control !== undefined) validateCheckControl(control);
  const events = control !== undefined || process.env.WORKBENCH_CHECK_EVENTS === "1";
  return [
    ...(control ? ["export WORKBENCH_CHECK_DETAILS=1"] : []),
    // An EXIT trap can run inside a redirected brace group when sh reads a script file.
    "exec 3>&1 4>&2",
    "trap 'exit 130' INT",
    "trap 'exit 143' TERM",
    `workbench_check_total=${String(total)}`,
    'workbench_check_log_dir="${WORKBENCH_BUILD_DIR:-${TMPDIR:-/tmp}}"/' + quote(checkLogSubdirectory(run)),
    `workbench_check_verbose=${verbose ? "1" : "0"}`,
    `workbench_check_events=${events ? "1" : "0"}`,
    `workbench_check_control=${quote(control ?? "")}`,
    "workbench_check_tag_details=0",
    String.raw`workbench_check_event() {
  if [ -n "$workbench_check_control" ]; then
    printf '\nWORKBENCH_CHECK_CONTROL\t%s\t%s\t%s\n' "$workbench_check_control" "$1" "$workbench_check_step"
  else printf '\nWORKBENCH_CHECK_EVENT\t%s\t%s\n' "$1" "$workbench_check_step"; fi
}
workbench_check_show_log() {
  if [ "$workbench_check_tag_details" = 1 ]; then
    sed "s/^WORKBENCH_CHECK_DETAIL	/&$workbench_check_step	/"
  else cat; fi
}
workbench_check_failed() {
  workbench_check_status=$?
  exec 1>&3 2>&4
  if [ "$workbench_check_events" = 1 ]; then workbench_check_event fail
  else printf '[check %s/%s] Failed %s\n' "$workbench_check_step" "$workbench_check_total" "$workbench_check_label"; fi
  if [ "$workbench_check_verbose" = 0 ] && [ "$workbench_check_stream" = 0 ] && [ "$workbench_check_replay" != 0 ]; then workbench_check_show_log < "$workbench_check_log"; fi
  exit "$workbench_check_status"
}
workbench_check_start() {
  workbench_check_step=$1 workbench_check_label=$2 workbench_check_replay=1
  workbench_check_stream=$3
  if [ "$workbench_check_events" = 1 ]; then workbench_check_event start
  else printf 'Running %s\n' "$workbench_check_label"; fi
  if [ "$workbench_check_verbose" = 0 ] && [ "$workbench_check_stream" = 0 ]; then
    mkdir -p "$workbench_check_log_dir"
    workbench_check_log=$(mktemp "$workbench_check_log_dir/step-$workbench_check_step.XXXXXX")
  fi
  trap workbench_check_failed 0
}
workbench_check_done() {
  trap - 0
  if [ "$workbench_check_verbose" = 0 ] && [ "$workbench_check_stream" = 0 ]; then
    if [ "$workbench_check_tag_details" = 1 ]; then
      grep '^WORKBENCH_CHECK_DETAIL' "$workbench_check_log" | workbench_check_show_log
    else grep '^WORKBENCH_CHECK_DETAIL' "$workbench_check_log" || :; fi
  fi
  if [ "$workbench_check_events" = 1 ]; then workbench_check_event pass
  else printf '[check %s/%s] Passed %s\n' "$workbench_check_step" "$workbench_check_total" "$workbench_check_label"; fi
}
# POSIX wait only names a particular child; private completion files identify children ready to reap.
workbench_check_run_parallel() {
  local_limit=$1; shift
  local_done="$workbench_check_log_dir"
  mkdir -p "$local_done"
  local_running= local_status=0 local_active=0
  while [ "$#" -gt 0 ] || [ "$local_active" -gt 0 ]; do
    local_live=
    for local_job in $local_running; do
      local_pid=${"$"}{local_job%:*} local_step=${"$"}{local_job#*:}
      if [ "$#" -eq 0 ] || [ -f "$local_done/parallel-$local_step" ] || ! kill -0 "$local_pid" 2>/dev/null; then
        wait "$local_pid" || local_status=$?
        rm -f "$local_done/parallel-$local_step"
        local_active=$((local_active - 1))
      else local_live="$local_live $local_job"; fi
    done
    local_running=$local_live
    if [ "$local_status" -ne 0 ]; then shift "$#"; fi
    while [ "$#" -gt 0 ] && [ "$local_active" -lt "$local_limit" ]; do
      (
        set +e
        (set -e; "workbench_check_parallel_$1")
        local_result=$?
        : > "$local_done/parallel-$1"
        exit "$local_result"
      ) &
      local_running="$local_running $!:$1"
      local_active=$((local_active + 1))
      shift
    done
    if [ "$local_active" -gt 0 ] && [ "$#" -gt 0 ]; then sleep 0.05; fi
  done
  return "$local_status"
}`,
  ];
}

/** Redirection preserves shared shell state and the caller's errexit behavior. */
export function checkOutput(
  commands: string[],
  label: string,
  step: number,
  verbose: boolean,
  after: string[] = [],
  stream = false,
): string[] {
  const body = commands.join("\n");
  return [
    `workbench_check_start ${String(step)} ${quote(label)} ${stream ? "1" : "0"}`,
    verbose || stream ? body : `{\n${body}\n} >"$workbench_check_log" 2>&1`,
    ...after,
    "workbench_check_done",
  ];
}

/** Admit another independent check when a slot opens, then drain the batch at the barrier. */
export function parallelCheckOutput(commands: string[][], limit = commands.length): string[] {
  return [
    ...commands.flatMap((step, index) => [
      `workbench_check_parallel_${String(index)}() (`,
      "workbench_check_tag_details=1",
      ...step,
      ")",
    ]),
    `workbench_check_run_parallel ${String(limit)} ${commands.map((_, index) => String(index)).join(" ")}`,
  ];
}

/** Concise failures show bounded context; the complete bytes remain in the retained log. */
export async function checkFailureExcerpt(path: string, signal?: AbortSignal): Promise<string> {
  return failureExcerpt(
    path,
    (line) =>
      line.startsWith(checkDetailPrefix) ||
      line.startsWith(checkProgressPrefix) ||
      line.startsWith("WORKBENCH_CHECK_CONTROL\t") ||
      /^WORKBENCH_CHECK_EVENT\t(?:start|pass|fail)\t[0-9]+$/.test(line),
    signal,
  );
}
