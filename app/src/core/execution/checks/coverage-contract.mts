export const coverageSummaryPath = "coverage/coverage-summary.json";
export const coverageSummaryName = "coverage-summary.json";
export const normalizedCoverageReports = ["report.json", "profile.out", coverageSummaryName] as const;
export const rawCoverageReports = ["report.json", "profile.out", "jacoco.xml", "lcov.info"] as const;
export const javaCoverageEvidence = "java-coverage/.workbench-run.json";
export const retainedCoverageNames = [...rawCoverageReports, coverageSummaryName, "tests.json"] as const;
export const coverageReportLimit = 64 * 1024 ** 2;

export function coverageEvidenceStep(name: string): number | undefined {
  const match = /^coverage-([1-9]\d*)\.(.+)$/.exec(name);
  if (
    !match?.[1] ||
    !retainedCoverageNames.some(
      (format) => match[2] === format || match[2] === `${format}.zst` || match[2] === `${format}.gz`,
    )
  )
    return undefined;
  const step = Number(match[1]);
  return Number.isSafeInteger(step) ? step : undefined;
}
