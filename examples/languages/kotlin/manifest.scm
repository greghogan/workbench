(use-modules (gnu packages) (guix profiles))

(let ((tools (specifications->manifest
              '("bash" "coreutils" "git" "maven" "openjdk:jdk" "node" "nss-certs"))))
  (if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain")
      tools
      (manifest-add tools
                    (list (package->manifest-entry
                           (load (string-append (dirname (current-filename)) "/check-inputs.scm")))))))
