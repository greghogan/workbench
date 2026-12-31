;; Run with the worker's Guix before sending an input closure. The coordinator
;; supplies store names only. Its channel, URLs and keys confer no authority.
(use-modules (guix store) (ice-9 rdelim) (ice-9 match) (srfi srfi-1))

(with-store store
  (define (missing? path)
    (not (valid-path? store path)))

  (define (prefetch paths)
    ;; Pass only concrete outputs to build-things. A .drv would request a
    ;; build, and a missing derivation must instead come from the coordinator.
    (let* ((needed (filter missing? paths))
           (outputs (remove derivation-path? needed))
           (available (if (null? outputs) '() (substitutable-paths store outputs))))
      (unless (null? available)
        (build-things store available))
      (for-each (lambda (path) (when (missing? path) (display path) (newline))) needed)))

  ;; Skip warm paths and bound each daemon query. Keep the original dependency
  ;; order so a signed Guix export can supply the remaining inputs directly.
  (set-build-options store #:use-substitutes? #t #:offload? #f #:max-build-jobs 0)
  (let loop ((paths '()) (count 0))
    (match (read-line)
      ((? eof-object?) (prefetch (reverse paths)))
      ((? valid-path-syntax? path)
       (if (= count 127)
           (begin (prefetch (reverse (cons path paths))) (loop '() 0))
           (loop (cons path paths) (+ count 1))))
      (path (error "expected an exact Guix store path" path)))))
