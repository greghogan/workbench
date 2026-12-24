#lang racket/base

(module+ test
  (require racket/runtime-path
           racket/system
           rackunit
           "../scripts/paths.rkt")

  (define-runtime-path command "../bin/workbench-count.rkt")

  (define (check-command args expected-code expected-stdout expected-stderr)
    (define stdout (open-output-string))
    (define stderr (open-output-string))
    (define code
      (parameterize ([current-output-port stdout]
                     [current-error-port stderr])
        (apply system*/exit-code (racket-executable) command args)))
    (check-equal? code expected-code)
    (check-equal? (get-output-string stdout) expected-stdout)
    (check-equal? (get-output-string stderr) expected-stderr))

  (test-case "the command emits one JSON result"
    (check-command '("one two three") 0 "{\"words\":3}\n" "")
    (check-command '("  ") 0 "{\"words\":0}\n" ""))
  (test-case "the command requires one argument"
    (check-command '() 2 "" "Usage: workbench-count TEXT\n")
    (check-command '("one" "two") 2 "" "Usage: workbench-count TEXT\n")))
