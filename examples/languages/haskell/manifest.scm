(use-modules (gnu packages) (guix packages) (guix profiles) (srfi srfi-1))

(define root (dirname (current-filename)))
(define release (load (string-append root "/package.scm")))
(define tools (map cadr (package-native-inputs release)))
(define checks
  (map specification->package
       '("gcc-toolchain" "ormolu" "hlint" "git" "bash" "coreutils" "tar" "gzip")))

(packages->manifest
 (append checks
         (if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain")
             (remove (lambda (input) (string=? (package-name input) "workbench-check-inputs")) tools)
             tools)))
