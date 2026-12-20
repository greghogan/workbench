(use-modules (gnu packages) (guix packages) (guix gexp)
             (guix build-system gnu) ((guix licenses) #:prefix license:))

(define root (dirname (current-filename)))
(define jdk (specification->package "openjdk"))
(define inputs (load (string-append root "/check-inputs.scm")))

(package
  (name "workbench-kotlin-reference")
  (version "0.1.0")
  (source
   (local-file root "kotlin-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (not (member (basename file)
                                        '(".git" ".gradle" "build" "dist" "coverage" "target" "gradle"))))))
  (build-system gnu-build-system)
  (arguments
   (list #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (delete 'build)
             (delete 'check)
             (replace 'install
               (lambda* (#:key inputs #:allow-other-keys)
                 (setenv "JAVA_HOME" (dirname (dirname (search-input-file inputs "/bin/javac"))))
                 (invoke "sh" "scripts/install-release.sh" #$output
                         (search-input-file inputs "/bin/sh")
                         (string-append #$(this-package-native-input "workbench-check-inputs")
                                        "/share/workbench/check-inputs")))))))
  (native-inputs `(("jdk" ,jdk "jdk")
                   ("maven" ,(specification->package "maven"))
                   ("workbench-check-inputs" ,inputs)))
  (synopsis "Workbench Kotlin reference")
  (description "An independently packaged Workbench language example.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
