(use-modules (gnu packages ocaml) (guix profiles) (gnu packages))

(define root (dirname (current-filename)))
(define project (load (string-append root "/package.scm")))
(define common-tools '("node" "git" "bash"))
(define (check-tools tools)
  (manifest-add (specifications->manifest tools)
                (map package->manifest-entry
                     (list ocaml-4.14 ocaml-findlib dune ocamlformat ocaml-bisect-ppx opam))))

(if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain")
    (check-tools (append common-tools '("coreutils" "tar" "gzip")))
    ;; The development manifest already supplies the GNU tools used by Dune builds.
    (concatenate-manifests
     (list (package->development-manifest project) (check-tools common-tools))))
