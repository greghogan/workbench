(use-modules (gnu packages) (guix profiles))

(define root (dirname (current-filename)))
(define ktlint ((load (string-append root "/ktlint.scm")) root))

(manifest-add
 (specifications->manifest '("bash" "coreutils" "git" "maven" "openjdk:jdk" "node" "nss-certs"))
 (map package->manifest-entry
      (if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain")
          (list ktlint)
          (list ktlint (load (string-append root "/check-inputs.scm"))))))
