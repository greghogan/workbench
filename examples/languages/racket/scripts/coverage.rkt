#lang racket/base

(require cover
         json
         racket/file
         racket/match
         racket/path
         racket/string
         racket/system
         "paths.rkt")

(define sources (shipped-files))

(define (collect files submodule)
  (define env (make-cover-environment))
  ;; Compile every shipped file for Cover before running any entry point. Cover's
  ;; empty submodule list compiles the files without instantiating their modules.
  (apply test-files! #:env env #:submod '() sources)
  (unless (apply test-files! #:env env #:submod submodule #:dont-compile sources files)
    (raise-user-error 'coverage "the instrumented Racket run failed"))
  (parameterize ([irrelevant-submodules '(test)])
    (define coverage (get-test-coverage env))
    (for/list ([file (in-list sources)])
      (define key (path->string (simple-form-path file)))
      (define text (file->string file #:mode 'text))
      (for/list ([position (in-range 1 (add1 (string-length text)))])
        (coverage key position)))))

(define (command-coverage)
  (list (collect (list (list command-file '#("one two three"))) 'main)
        (collect (list command-file) 'main)))

(define (report-lines file histories)
  (call-with-input-file file
                        #:mode 'text
                        (lambda (input)
                          (define position 0)
                          (define-values (covered total)
                            (for/fold ([covered 0]
                                       [total 0])
                                      ([line (in-lines input)])
                              (define length (string-length line))
                              (define states
                                (for/list ([index (in-range position (+ position length))])
                                  (define hits
                                    (map (lambda (history) (vector-ref history index)) histories))
                                  (cond
                                    [(memq 'covered hits) 'covered]
                                    [(memq 'uncovered hits) 'uncovered]
                                    [else 'irrelevant])))
                              (set! position (+ position length 1))
                              (cond
                                [(memq 'uncovered states) (values covered (add1 total))]
                                [(memq 'covered states) (values (add1 covered) (add1 total))]
                                [else (values covered total)])))
                          (hasheq 'lines (hasheq 'covered covered 'total total)))))

(define (report)
  (define unit (collect (test-files) 'test))
  (define command-results (make-temporary-file "racket-command-coverage-~a"))
  (define commands
    (dynamic-wind
     void
     (lambda ()
       (unless (system* (racket-executable) "scripts/coverage.rkt" "command" command-results)
         (raise-user-error 'coverage "the command coverage subprocess failed"))
       (call-with-input-file command-results read))
     (lambda () (delete-file command-results))))
  (define metrics
    (for/hasheq ([file (in-list sources)]
                 [unit-history (in-list unit)]
                 [command-histories (in-list (apply map list commands))])
      (define key (string->symbol (string-replace (path->string file) "\\" "/")))
      (define histories (map list->vector (cons unit-history command-histories)))
      (values key (report-lines file histories))))
  (define output (or (getenv "WORKBENCH_COVERAGE_DIR") "coverage"))
  (make-directory* output)
  (call-with-output-file (build-path output "coverage-summary.json")
                         #:exists 'truncate/replace
                         (lambda (port)
                           (write-json metrics port)
                           (newline port)))
  (define-values (covered total)
    (for/fold ([covered 0]
               [total 0])
              ([entry (in-hash-values metrics)])
      (define lines (hash-ref entry 'lines))
      (values (+ covered (hash-ref lines 'covered)) (+ total (hash-ref lines 'total)))))
  (printf "Racket line coverage: ~a/~a (required 90%)\n" covered total)
  (unless (and (> total 0) (>= (* covered 10) (* total 9)))
    (exit 1)))

(match (vector->list (current-command-line-arguments))
  ['() (report)]
  [(list "command" output)
   (call-with-output-file output #:exists 'truncate (lambda (port) (write (command-coverage) port)))]
  [_ (raise-user-error 'coverage "unexpected coverage arguments")])
