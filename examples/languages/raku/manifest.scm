(use-modules (gnu packages) (guix profiles))

(let ((tools (specifications->manifest
              '("rakudo" "perl6-zef" "node" "git" "bash" "coreutils" "grep" "tar" "gzip"))))
  (if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain")
      tools
      (manifest-add
       tools
       (list (package->manifest-entry
              (load (string-append (dirname (current-filename)) "/check-inputs.scm")))))))
