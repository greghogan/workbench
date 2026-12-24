(use-modules (gnu packages) (guix packages) (guix gexp)
             (guix build-system gnu) ((guix licenses) #:prefix license:))

(define root (dirname (current-filename)))
(define inputs (load (string-append root "/check-inputs.scm")))
(define nim-release-tools
  (map specification->package '("nim" "gcc-toolchain" "node" "tar" "gzip")))

(package
  (name "workbench-nim-reference")
  (version "0.1.0")
  (source
   (local-file root "nim-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (member (basename file)
                                   '("nim" "src" "scripts" "LICENSE" "workbench_count.nimble"
                                     "nimble.lock" "managed-extra-inputs.json" "workbench_count.nim"
                                     "workbench_count_cli.nim" "check.mjs" "managed-release.mjs" "nimble-inputs.mts"
                                     "release-verify.mjs")))))
  (build-system gnu-build-system)
  (arguments
   (list #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (delete 'build)
             (delete 'check)
             (replace 'install
               (lambda _
                 (let ((licenses (string-append #$output "/share/licenses/workbench-nim-reference")))
                   (setenv "WORKBENCH_CHECK_INPUTS"
                           (string-append #$(this-package-native-input "workbench-check-inputs")
                                          "/share/workbench/check-inputs"))
                   (setenv "WORKBENCH_CC"
                           (string-append #$(this-package-native-input "gcc-toolchain") "/bin/gcc"))
                   (setenv "WORKBENCH_RELEASE_OUTPUT" #$output)
                   (invoke "node" "scripts/managed-release.mjs")
                   (mkdir-p licenses)
                   (for-each (lambda (name)
                               (rename-file (string-append #$output "/bin/" name)
                                            (string-append licenses "/" name)))
                             '("LICENSE" "jsony-LICENSE"))))))))
  (native-inputs (append nim-release-tools (list inputs)))
  (synopsis "Count whitespace-separated words")
  (description "A Workbench language reference with a locked Nimble dependency.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
