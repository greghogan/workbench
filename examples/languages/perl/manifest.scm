(use-modules (gnu packages) (guix profiles))

(let ((tools (specifications->manifest
              '("perl" "gcc-toolchain" "make" "git" "node" "bash" "coreutils" "tar" "gzip" "zlib"))))
  (if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain")
      tools
      (manifest-add
       tools
       (list (package->manifest-entry
              (load (string-append (dirname (current-filename)) "/check-inputs.scm")))))))
