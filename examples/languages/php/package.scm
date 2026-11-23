(use-modules (guix packages) (guix gexp) (guix utils)
             (guix build-system gnu) ((guix licenses) #:prefix license:)
             (gnu packages))

;; PHP 8.5.14 on AArch64 needs more than 4 KiB just to emit the JIT stubs.
;; With 16 KiB GH-25165 runs out of space in a side trace as intended.
;; Recheck the upstream fixture when updating the channel.
(define runtime
  (let ((php (specification->package "php")))
    (if (and (target-aarch64?) (string=? (package-version php) "8.5.14"))
        (package/inherit php
          (arguments
           (substitute-keyword-arguments (package-arguments php)
             ((#:phases phases)
              #~(modify-phases #$phases
                  (add-after 'unpack 'size-jit-regression-buffer
                    (lambda _
                      (substitute* "ext/opcache/tests/jit/gh25165.phpt"
                        (("opcache[.]jit_buffer_size=4K")
                         "opcache.jit_buffer_size=16K")))))))))
        php)))

(package
  (name "workbench-php-reference")
  (version "0.1.0")
  (source (local-file "." "php-reference-source" #:recursive? #t
                        #:select? (lambda (file stat)
                                    (not (member (basename file)
                                                 '(".git" "node_modules" "build" "dist" "coverage"
                                                   ".venv" "__pycache__" "target"))))))
  (build-system gnu-build-system)
  (arguments
   (list #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (replace 'build (lambda _ #t))
             (replace 'check (lambda _
             (invoke "php" "-r"
                     "require 'src/Arithmetic.php'; if (WorkbenchReference\\Arithmetic::sum([20,22]) !== 42 || WorkbenchReference\\Arithmetic::countByte('banana',97) !== 3) exit(1);")))
             (replace 'install (lambda* (#:key inputs #:allow-other-keys)
               (copy-recursively "src" (string-append #$output "/src"))
               (mkdir-p (string-append #$output "/bin"))
               (copy-file "bin/count" (string-append #$output "/bin/count.php"))
               (call-with-output-file (string-append #$output "/bin/count")
                 (lambda (port)
                   (format port "#!~a~%exec ~a ~a/bin/count.php \"$@\"~%"
                           (search-input-file inputs "/bin/sh")
                           #$(file-append runtime "/bin/php") #$output)))
               (chmod (string-append #$output "/bin/count") #o755))))))
  (native-inputs (map specification->package '()))
  (propagated-inputs (list runtime))
  (synopsis "Workbench php reference")
  (description "An independently packaged Workbench language example.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
