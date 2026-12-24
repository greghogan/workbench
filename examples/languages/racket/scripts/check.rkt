#lang racket/base

(require racket/file
         racket/match
         racket/path
         racket/port
         racket/system
         "paths.rkt")

(define raco
  (or (getenv "WORKBENCH_RACO")
      (find-executable-path "raco")
      (raise-user-error 'check "raco is required")))

(define (run program . args)
  (define status (apply system*/exit-code program args))
  (unless (zero? status)
    (exit status)))

(define (format-check)
  (define drift
    (for/list ([file (in-list (project-files))]
               #:unless (let ([formatted (with-output-to-string (lambda () (run raco "fmt" file)))])
                          (equal? (file->string file #:mode 'text) formatted)))
      file))
  (unless (null? drift)
    (for ([file (in-list drift)])
      (eprintf "Formatting differs: ~a\n" file))
    (exit 1)))

(define (release)
  (define destination
    (path->complete-path (or (getenv "WORKBENCH_RACKET_RELEASE_DIR") "dist/racket")))
  (define temporary (make-temporary-file "workbench-racket-release-~a" 'directory))
  (define executable
    (build-path temporary
                (if (eq? (system-type 'os) 'windows) "workbench-count.exe" "workbench-count")))
  (dynamic-wind void
                (lambda ()
                  (run raco "exe" "-o" executable command-file)
                  (make-directory* (path-only destination))
                  (run raco "distribute" destination executable))
                (lambda () (delete-directory/files temporary))))

(match (vector->list (current-command-line-arguments))
  [(list "format") (format-check)]
  [(list "format-write") (apply run raco "fmt" "-i" (project-files))]
  ;; review supports #lang racket/base. Package metadata uses #lang info.
  [(list "lint") (apply run raco "review" (cdr (project-files)))]
  [(list "compile") (apply run raco "make" (project-files))]
  [(list "test") (apply run raco "test" "--process" (test-files))]
  [(list "coverage") (run (racket-executable) "scripts/coverage.rkt")]
  [(list "release") (release)]
  [_ (raise-user-error 'check "expected one Workbench Racket check role")])
