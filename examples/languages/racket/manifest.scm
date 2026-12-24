(use-modules (gnu packages) (guix packages) (guix profiles))

(define root (dirname (current-filename)))
(define tools '("node" "git" "coreutils" "tar" "gzip" "bash"))
(define toolchain-only?
  (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain"))

(if toolchain-only?
    (specifications->manifest (append tools '("racket-minimal")))
    (let ((reference (load (string-append root "/package.scm"))))
      ;; Use the Racket runtimes directly; the release build system also injects its own GNU tools.
      (packages->manifest
       (append (map specification->package tools)
               (map cadr (package-native-inputs reference))
               (list (load (string-append root "/check-inputs.scm")))))))
