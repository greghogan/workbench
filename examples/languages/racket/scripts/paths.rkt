#lang racket/base

(require racket/file
         racket/path)

(provide command-file
         racket-executable
         shipped-files
         test-files
         project-files)

(define (racket-executable)
  (or (getenv "WORKBENCH_RACKET")
      (find-executable-path (find-system-path 'exec-file))
      (raise-user-error 'check "racket is required")))

(define (racket-files directory)
  (sort (find-files (lambda (path) (equal? (path-get-extension path) #".rkt")) directory) path<?))

(define command-file (build-path "bin" "workbench-count.rkt"))
(define (shipped-files)
  (append (racket-files "bin") (racket-files "lib")))
(define (test-files)
  (racket-files "test"))
(define (project-files)
  (append (list (string->path "info.rkt")) (shipped-files) (test-files) (racket-files "scripts")))
