#lang racket/base

(require racket/contract/base
         racket/string
         threading)

(provide (contract-out [word-count (-> string? exact-nonnegative-integer?)]))

(define whitespace #px"(?:[\t\n\v\f\r\u0085]|\\p{Z})+")

(define (word-count text)
  (~> text (string-split whitespace) length))
