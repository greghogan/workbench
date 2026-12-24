(use-modules (gnu packages) (guix packages) (guix gexp) (guix build-system gnu)
             ((guix licenses) #:prefix license:))

(define root (dirname (current-filename)))
(define inputs (load (string-append root "/check-inputs.scm")))

(package
  (name "workbench-count")
  (version "0.1.0")
  (source
   (local-file root "haskell-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (not (member (basename file)
                                        '(".git" "cabal.project.local" "dist-newstyle" "dist" "coverage"))))))
  (build-system gnu-build-system)
  (arguments
   (list #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (delete 'build)
             (delete 'check)
             (replace 'install
               (lambda _
                 (invoke "node" "scripts/managed-release.mjs" #$output
                         (string-append #$(this-package-native-input "workbench-check-inputs")
                                        "/share/workbench/check-inputs")
                         (string-append #$(this-package-native-input "ghc") "/bin/ghc")
                         (string-append #$(this-package-native-input "cabal-install") "/bin/cabal")))))))
  (native-inputs (append (map specification->package '("ghc" "cabal-install" "node")) (list inputs)))
  (synopsis "Count whitespace-delimited words")
  (description "An independently packaged Workbench language example.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
