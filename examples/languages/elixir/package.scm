(use-modules (gnu packages) (guix packages) (guix gexp)
             (guix build-system gnu) ((guix licenses) #:prefix license:))

(define root (dirname (current-filename)))
(define inputs (load (string-append root "/check-inputs.scm")))

(package
  (name "workbench-elixir-reference")
  (version "0.1.0")
  (source
   (local-file root "elixir-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (not (member (basename file)
                                        '(".git" "_build" "deps" "dist" "cover" "coverage"))))))
  (build-system gnu-build-system)
  (arguments
   (list #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (delete 'build)
             (delete 'check)
             (replace 'install
               (lambda _
                 (let* ((repository (string-append #$(this-package-native-input "workbench-check-inputs")
                                                   "/share/workbench/check-inputs/hex"))
                        (home (string-append (getcwd) "/mix-home"))
                        (hex (string-append home "/archives/hex-2.8.0/hex-2.8.0/ebin")))
                   (setenv "MIX_HOME" home)
                   (setenv "MIX_DEPS_PATH" (string-append (getcwd) "/deps"))
                   (setenv "HEX_OFFLINE" "1")
                   (setenv "MIX_ENV" "prod")
                   (invoke "mix" "archive.install" (string-append repository "/hex-2.8.0.ez") "--force")
                   (invoke "mix" "local.rebar" "rebar3" (string-append repository "/rebar3") "--force")
                   (invoke "elixir" "-pa" hex "scripts/locked-hex.exs" "install-repository" repository)
                   (invoke "mix" "compile" "--warnings-as-errors" "--all-warnings")
                   (invoke "mix" "release" "--path" #$output)))))))
  (native-inputs
   (list (load (string-append root "/runtime.scm")) (specification->package "erlang@28") inputs))
  (synopsis "Workbench Elixir reference")
  (description "An independently packaged Workbench language example.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
