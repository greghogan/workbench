import { relative, resolve } from "node:path";
import { readLanguageRoots } from "../../projects/project-configuration.js";
import { perlAbi } from "../../toolchains/perl-manager.js";
import { quote } from "../../toolchains/toolchains.js";
/** Session settings belong to the language root, regardless of how its checks invoke the tools. */
export function checkLanguageSession(root: string, directory: string, environment: string, coverageTools: boolean) {
  const language = readLanguageRoots(root).find(({ path }) => !relative(directory, resolve(root, path)))?.language;
  if (language === "perl") {
    const selected = coverageTools ? "1" : "0";
    return {
      prelude(launcher: string[]) {
        return environment === "native"
          ? []
          : [
              `export WORKBENCH_PERL_COVERAGE=${selected}`,
              `WORKBENCH_PERL_ABI="$(${[...launcher, "perl-check-exec", "--", "abi"].map(quote).join(" ")})"`,
              "export WORKBENCH_PERL_ABI",
            ];
      },
      prepare(env: NodeJS.ProcessEnv) {
        if (environment === "native") {
          env.WORKBENCH_PERL_COVERAGE = selected;
          env.WORKBENCH_PERL_ABI = perlAbi(directory, env);
        }
      },
    };
  }
  return undefined;
}
