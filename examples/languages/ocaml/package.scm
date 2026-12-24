(use-modules (gnu packages ocaml) (guix packages) (guix gexp)
             (guix build-system dune) ((guix licenses) #:prefix license:))

(define root (dirname (current-filename)))
(define sources
  '("LICENSE" "dune" "dune-project" "workbench_count.opam" "bin" "lib" "test"))

(package
  (name "workbench-ocaml-reference")
  (version "0.1.0")
  (source
   (local-file root "ocaml-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (or (string=? file root)
                               (let* ((relative (substring file (+ (string-length root) 1)))
                                      (separator (string-index relative #\/))
                                      (entry (substring relative 0
                                                        (or separator (string-length relative)))))
                                 (member entry sources))))))
  (build-system dune-build-system)
  (arguments (list #:package "workbench_count"
                   #:ocaml ocaml-4.14
                   #:dune dune
                   #:findlib ocaml-findlib))
  (propagated-inputs (list ocaml-yojson))
  (synopsis "Count whitespace-delimited words")
  (description "A Dune library and native command demonstrating locked OCaml development.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
