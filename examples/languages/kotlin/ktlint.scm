(use-modules (gnu packages) (guix packages) (guix download)
             (guix base64) (guix gexp) (guix build-system trivial)
             ((guix licenses) #:prefix license:) (json) (srfi srfi-1))

;; Load the same package for both Kotlin build systems, using the selected root's reviewed inputs.
(lambda (root)
  (let* ((declaration (call-with-input-file (string-append root "/managed-extra-inputs.json") json->scm))
         (asset (find (lambda (entry) (string=? "ktlint/ktlint.jar" (assoc-ref entry "destination")))
                      (vector->list (assoc-ref declaration "inputs")))))
    (package
      (name "workbench-ktlint")
      (version (basename (dirname (assoc-ref asset "url"))))
      (source (origin
                (method url-fetch)
                (uri (assoc-ref asset "url"))
                (file-name "ktlint.jar")
                (sha256 (base64-decode (substring (assoc-ref asset "hash") 7)))))
      (build-system trivial-build-system)
      (arguments
       (list #:modules '((guix build utils))
             #:builder #~(begin
                          (use-modules (guix build utils))
                          (let* ((bin (string-append #$output "/bin"))
                                 (launcher (string-append bin "/ktlint")))
                            (mkdir-p bin)
                            (call-with-output-file launcher
                              (lambda (port)
                                (format port "#!~a\nexec java --enable-native-access=ALL-UNNAMED -jar ~a \"$@\"\n"
                                        #$(file-append (specification->package "bash-minimal") "/bin/sh")
                                        #$source)))
                            (chmod launcher #o755)))))
      (home-page "https://pinterest.github.io/ktlint/")
      (synopsis "Pinned Kotlin linter for Workbench checks")
      (description "Standalone ktlint executable for the Kotlin references.")
      (license license:expat))))
