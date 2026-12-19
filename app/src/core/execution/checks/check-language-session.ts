import { checkLanguages } from "./check-environment.js";
import { perlAbi } from "../../toolchains/perl-manager.js";
import { rakuCheckInstallation } from "../../toolchains/raku-manager.js";
import { quote } from "../../toolchains/toolchains.js";
/** Custom checks can use any registered language. A suite declares its
 * language, so focused checks avoid preparing unrelated runtimes. */
export function checkLanguageSession(
  root: string,
  directory: string,
  environment: string,
  coverageTools: boolean,
  checks: readonly { language?: string }[],
) {
  const languages = new Set(
    checks.every((check) => check.language) ? checks.map((check) => check.language) : checkLanguages(root, directory),
  );
  const perl = languages.has("perl");
  const raku = languages.has("raku");
  if (!perl && !raku) return;
  const selected = coverageTools ? "1" : "0";
  return {
    prelude(launcher: string[]) {
      return perl && environment !== "native"
        ? [
            `export WORKBENCH_PERL_COVERAGE=${selected}`,
            `WORKBENCH_PERL_ABI="$(${[...launcher, "perl-check-exec", "--", "abi"].map(quote).join(" ")})"`,
            "export WORKBENCH_PERL_ABI",
          ]
        : [];
    },
    prepare(env: NodeJS.ProcessEnv, scoped: boolean) {
      if (environment !== "native") return;
      if (perl) {
        env.WORKBENCH_PERL_COVERAGE = selected;
        env.WORKBENCH_PERL_ABI = perlAbi(directory, env);
      }
      if (raku && scoped) env.WORKBENCH_RAKU_RUNTIME = rakuCheckInstallation(directory, env).runtime;
    },
  };
}
