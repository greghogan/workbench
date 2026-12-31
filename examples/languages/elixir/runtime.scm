(use-modules (gnu packages) (guix packages) (guix gexp) (guix utils))

;; Under aarch64 emulation the Mix suite starts additional BEAM processes.
;; Keep every test and assertion, but give those processes time to start.
;; Recheck the upstream timeouts when updating the channel.
(define runtime (specification->package "elixir@1.19"))
(if (and (target-aarch64?) (string=? (package-version runtime) "1.19.7"))
    (package/inherit runtime
      (arguments
       (substitute-keyword-arguments (package-arguments runtime)
         ((#:phases phases)
          #~(modify-phases #$phases
              (add-before 'check 'allow-emulated-mix-startup
                (lambda _
                  (setenv "ELIXIR_ASSERT_TIMEOUT" "30000")
                  (substitute* "lib/mix/test/test_helper.exs"
                    (("ExUnit.start[(]") "ExUnit.start(\n  timeout: 600_000,"))
                  (substitute* "lib/mix/test/mix/tasks/compile_test.exs"
                    (("timeout = 2_000") "timeout = 30_000")))))))))
    runtime)
