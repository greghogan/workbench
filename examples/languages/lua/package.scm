(use-modules (gnu packages) (guix packages) (guix gexp)
             (guix build-system gnu) ((guix licenses) #:prefix license:))

(define root (dirname (current-filename)))
(define lua (specification->package "lua@5.4"))
(define inputs (load (string-append root "/check-inputs.scm")))

(package
  (name "workbench-lua-reference")
  (version "0.1.0")
  (source
   (local-file root "lua-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (not (member (basename file)
                                        '(".git" "build" "dist" "coverage" "luac.out"))))))
  (build-system gnu-build-system)
  (arguments
   (list #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (delete 'build)
             (delete 'check)
             (replace 'install
               (lambda* (#:key inputs #:allow-other-keys)
                 (invoke "sh" "scripts/install-release.sh" #$output
                         (search-input-file inputs "/bin/sh")
                         (string-append #$(this-package-native-input "workbench-check-inputs")
                                        "/share/workbench/check-inputs")))))))
  (native-inputs (list lua (specification->package "unzip") inputs))
  (synopsis "Workbench Lua reference")
  (description "An independently packaged Workbench language example.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
