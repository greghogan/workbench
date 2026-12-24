(use-modules (gnu packages) (guix packages) (guix profiles))

(define root (dirname (current-filename)))
(define reference-package (load (string-append root "/package.scm")))
(define inputs
  (map cadr
       (filter (lambda (input)
                 (or (not (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain"))
                     (not (equal? (car input) "workbench-check-inputs"))))
               (package-native-inputs reference-package))))

(packages->manifest
 (append inputs (map specification->package '("bash" "coreutils" "git"))))
