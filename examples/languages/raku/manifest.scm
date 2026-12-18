(use-modules (gnu packages) (guix profiles))

(define toolchain-only? (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain"))
(define tools
  (specifications->manifest
   (append '("perl6-zef" "node" "git" "coreutils" "grep" "tar" "gzip")
           (if toolchain-only? '("rakudo" "bash") '()))))

(if toolchain-only?
    tools
    (concatenate-manifests
     (list (package->development-manifest
            (load (string-append (dirname (current-filename)) "/package.scm")))
           tools)))
