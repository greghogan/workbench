import type { DevelopmentProfile, ReleaseProfile, ToolProfile } from "../artifacts/profile-schema.js";
import type { ReleaseVersioning } from "../artifacts/release-version.mjs";
import type { RegistryCapability } from "../artifacts/registry-management-contract.js";
import type { CollectionPin } from "../collections/collection-schema.js";
import type { TargetDefinition } from "../execution/checks/check-targets.js";
import type { CIDestination } from "../execution/ci/ci-hosting.js";
import type { CompilerFamily } from "../toolchains/compiler-catalog.mjs";
export const workspaceSchemaVersion = 1;

export interface Project {
  id: string;
  name?: string;
  path: string;
}
export interface LanguageRoot {
  language: string;
  build_system?: "maven" | "gradle";
  rockspec?: string;
  path: string;
  checks?: "custom";
  ci_environments?: string[];
  ci_versions?: string[];
  ci_platforms?: string[];
  worker_platforms?: string[];
  ci_managed_architectures?: Record<string, string[]>;
  ci_compatibility?: boolean;
  standard?: string;
  compiler?: CompilerFamily;
  managed_compilers?: Partial<Record<"guix" | "nix", "clang" | "gcc">>;
  lto?: "off" | "thin" | "full";
  compilers?: Partial<Record<CompilerFamily, { minimum: string; ci_versions: string[]; ci_architectures?: string[] }>>;
}
export interface CheckDefinition {
  name: string;
  role: string;
  project?: string;
  path?: string;
  command: string[];
  input_groups?: string[];
  stages?: string[];
  extended?: boolean;
  online?: boolean;
  parallel?: boolean;
  max_workers?: number;
  requires_setup?: boolean;
  prepared_inputs?: string[];
  requires_build?: string[];
  environment?: string;
  warn_seconds?: number;
  ci?: TargetDefinition;
  coverage?: {
    command: string[];
    report?: string;
    stages?: string[];
    operating_systems?: string[];
    environments?: string[];
    architectures?: string[];
    ci?: TargetDefinition;
  };
}
export interface CheckInputGroup {
  paths?: string[];
  outputs?: string[];
  depends_on?: string[];
}
export interface CheckOrderDefinition {
  root: string;
  after: string;
  phase: "setup" | "complete";
}
export type Config = Record<string, unknown> & {
  integration?: { branch?: string; remote?: string };
  git?: { temporary_branch_prefixes?: Record<string, string[]> };
  records?: { archive_branch?: string; archive_group_size?: number };
  collections?: { sources?: CollectionPin[] };
  development?: { default?: string; profiles?: DevelopmentProfile[] };
  toolchains?: { profiles?: ToolProfile[] };
  release?: { profiles?: ReleaseProfile[]; versioning?: ReleaseVersioning };
  tool?: { repository: string; revision: string };
  bundle?: { compression?: "brotli" | "zlib" | "zstd" };
  markdown?: { wrap_width?: number };
  review?: { changes?: boolean; tasks?: boolean; task_approvals?: boolean; signed_commits?: boolean };
  checks?: {
    environment?: string;
    nix_docker_image?: string;
    allow_empty?: boolean;
    pass_environment?: string[];
    environment_files?: string[];
    inputs?: string[];
  };
  ci?: {
    destinations?: CIDestination[];
    registry_management?: Record<string, RegistryCapability>;
    cache?: { artifacts?: Record<string, "cache" | "download"> };
    operating_systems?: string[];
    architectures?: Partial<Record<"linux" | "macos" | "windows", string[]>>;
    environments?: string[];
    toolchains?: string[];
    images?: Partial<Record<"native" | "nix" | "guix", string>>;
  };
  compatibility?: { required?: boolean; data?: "ask" | "migrate" | "delete" };
  check?: CheckDefinition[];
  check_suite?: {
    language: string;
    path: string;
    input_groups?: string[];
    check_inputs?: Record<string, string[]>;
  }[];
  input_groups?: Record<string, CheckInputGroup>;
  check_order?: CheckOrderDefinition[];
};
