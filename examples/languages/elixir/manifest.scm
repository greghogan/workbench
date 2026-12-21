(use-modules (gnu packages) (guix profiles))

(define tools (specifications->manifest '("elixir@1.19" "erlang@28" "node" "git" "bash" "coreutils" "tar" "gzip")))
(define root (dirname (current-filename)))

(if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain")
    tools
    (manifest-add tools
                  (list (package->manifest-entry (load (string-append root "/check-inputs.scm"))))))
