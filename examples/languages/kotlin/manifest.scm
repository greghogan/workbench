(use-modules (gnu packages) (guix packages) (guix profiles) (guix download)
             (guix base64) (guix gexp) (guix build-system trivial)
             ((guix licenses) #:prefix license:) (json) (srfi srfi-1))

(define root (dirname (current-filename)))
(define asset
  (find (lambda (entry) (string=? "ktlint/ktlint.jar" (assoc-ref entry "destination")))
        (vector->list (assoc-ref (call-with-input-file
                                 (string-append root "/managed-extra-inputs.json") json->scm)
                                "inputs"))))
(define ktlint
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
    (description "Standalone ktlint executable for the Kotlin Maven reference.")
    (license license:expat)))

(manifest-add
 (specifications->manifest '("bash" "coreutils" "git" "maven" "openjdk:jdk" "node" "nss-certs"))
 (map package->manifest-entry
      (if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain")
          (list ktlint)
          (list ktlint (load (string-append root "/check-inputs.scm"))))))
