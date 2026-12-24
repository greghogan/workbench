#lang racket/base

(module+ main
  (require json
           "../lib/count.rkt")

  (define args (current-command-line-arguments))
  (cond
    [(= 1 (vector-length args))
     (write-json (hasheq 'words (word-count (vector-ref args 0))))
     (newline)]
    [else
     (eprintf "Usage: workbench-count TEXT\n")
     (exit 2)]))
