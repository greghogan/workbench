(use-modules (gnu packages) (guix profiles))

(define root (dirname (current-filename)))
(define tools
  (packages->manifest
   (cons (load (string-append root "/runtime.scm"))
         (map specification->package '("erlang@28" "node" "git" "bash" "coreutils" "tar" "gzip")))))

(if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain")
    tools
    (manifest-add tools
                  (list (package->manifest-entry (load (string-append root "/check-inputs.scm"))))))
