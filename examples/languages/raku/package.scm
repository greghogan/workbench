(use-modules (gnu packages) (guix packages) (guix gexp)
             (guix build-system gnu) ((guix licenses) #:prefix license:))

(define check-inputs
  (load (string-append (dirname (current-filename)) "/check-inputs.scm")))

(package
  (name "workbench-raku-reference")
  (version "0.1.0")
  (source
   (local-file "." "raku-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (not (member (basename file)
                                        '(".git" ".direnv" ".precomp" "build" "dist" "coverage"))))))
  (build-system gnu-build-system)
  (arguments
   (list #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (delete 'build)
             (replace 'install
               (lambda* (#:key inputs #:allow-other-keys)
                 (invoke "sh" "scripts/install-release.sh" #$output
                         (search-input-file inputs "/bin/bash")
                         (string-append #$check-inputs "/share/workbench/check-inputs"))))
             (delete 'check))))
  (inputs (map specification->package '("rakudo" "bash")))
  (native-inputs (list check-inputs))
  (synopsis "Workbench Raku reference")
  (description "A JSON array count command for the Workbench Raku reference.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
