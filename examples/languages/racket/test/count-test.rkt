#lang racket/base

(module+ test
  (require rackunit
           "../lib/count.rkt")

  (test-case "words are separated by whitespace"
    (check-equal? (word-count "one two three") 3)
    (check-equal? (word-count "  one\ttwo\nthree\r\n") 3)
    (check-equal? (word-count "café\u2003té") 2))
  (test-case "empty input contains no words"
    (check-equal? (word-count "") 0)
    (check-equal? (word-count " \t\n") 0)))
