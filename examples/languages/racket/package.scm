(use-modules (gnu packages racket) (guix packages) (guix gexp)
             (guix build-system gnu) (guix download) (guix base16)
             ((guix licenses) #:prefix license:) (json) (srfi srfi-1))

(define root (dirname (current-filename)))
(define lock
  (vector->list
   (assoc-ref
    (call-with-input-file (string-append root "/racket.lock.json") json->scm)
    "packages")))

(define (archive name)
  (let ((entry (find (lambda (entry) (equal? name (assoc-ref entry "name"))) lock)))
    (unless entry (error "Missing locked Racket package" name))
    (origin
      (method url-fetch)
      (uri (assoc-ref entry "url"))
      (file-name (string-append name (if (equal? "zip" (assoc-ref entry "format"))
                                        ".zip" ".tar.gz")))
      (sha256 (base16-string->bytevector (assoc-ref entry "sha256"))))))

(package
  (name "workbench-racket-reference")
  (version "0.1.0")
  (source
   (local-file root "racket-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (let ((relative (substring file (string-length root))))
                             (or (member relative '("" "/bin" "/lib" "/scripts"))
                                 (member relative '("/bin/workbench-count.rkt"
                                                    "/lib/count.rkt"
                                                    "/scripts/managed-release.sh")))))))
  (build-system gnu-build-system)
  (native-inputs (list racket-minimal racket-vm-cs))
  (arguments
   (list #:tests? #f
         #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (delete 'build)
             (replace 'install
               (lambda _
                 (setenv "WORKBENCH_GUIX_RACKET_BIN"
                         #$(file-append racket-vm-cs "/opt/racket-vm/bin"))
                 (invoke "sh" "scripts/managed-release.sh" #$output
                         #$(archive "threading-lib") #$(archive "compiler-lib")
                         #$(archive "scheme-lib") #$(archive "zo-lib")))))))
  (synopsis "Workbench Racket reference")
  (description "A Racket command that counts whitespace-delimited words.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
