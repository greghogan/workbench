(use-modules (gnu packages) (guix packages) (guix gexp)
             (guix build-system gnu) ((guix licenses) #:prefix license:))

(package
  (name "workbench-perl-reference")
  (version "0.1.0")
  (source
   (local-file "." "perl-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (not (member (basename file)
                                        '(".git" ".direnv" "build" "dist" "coverage"
                                          "cover_db" "local" "vendor" "blib"))))))
  (build-system gnu-build-system)
  (arguments
   (list #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (delete 'build)
             (replace 'check
               (lambda _ (invoke "perl" "-Ilib" "t/count.t")))
             (replace 'install
               (lambda* (#:key inputs #:allow-other-keys)
                 (let* ((lib (string-append #$output "/share/workbench-perl/lib"))
                        (bin (string-append #$output "/bin"))
                        (installed (string-append bin "/workbench-count"))
                        (perl (search-input-file inputs "/bin/perl"))
                        (modules (getenv "PERL5LIB")))
                   (copy-recursively "lib" lib)
                   (install-file "bin/workbench-count" bin)
                   (substitute* installed
                     (("^#!/usr/bin/env perl") (string-append "#!" perl)))
                   (wrap-program installed
                     `("PERL5LIB" prefix ( ,lib ,@(if modules (string-split modules #\:) '()))))
                   (install-file "LICENSE" (string-append #$output "/share/doc/workbench-perl"))))))))
  (inputs (map specification->package '("perl" "perl-json-xs")))
  (synopsis "Workbench Perl reference")
  (description "A JSON array count command for the Workbench Perl reference.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
