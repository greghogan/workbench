(use-modules (gnu packages) (guix packages) (guix profiles) (guix download)
             (guix base64) (guix gexp) (guix build-system trivial)
             ((guix licenses) #:prefix license:) (json) (srfi srfi-1)
             (srfi srfi-13))

(define root (dirname (current-filename)))
(define asset
  (find (lambda (entry) (string-prefix? "gradle/" (assoc-ref entry "destination")))
        (vector->list (assoc-ref (call-with-input-file
                                 (string-append root "/managed-extra-inputs.json") json->scm)
                                "inputs"))))
(define gradle
  (package
    (name "workbench-gradle")
    (version "9.8.1")
    (source (origin
              (method url-fetch)
              (uri (assoc-ref asset "url"))
              (sha256 (base64-decode (substring (assoc-ref asset "hash") 7)))))
    (build-system trivial-build-system)
    (arguments
     (list #:modules '((guix build utils) (ice-9 ftw))
           #:builder #~(begin
                        (use-modules (guix build utils) (ice-9 ftw))
                        (invoke #$(file-append (specification->package "unzip") "/bin/unzip") "-q" #$source)
                        (rename-file (car (scandir "." (lambda (item) (string-prefix? "gradle-" item)))) #$output))))
    (home-page "https://gradle.org/")
    (synopsis "Pinned Gradle distribution for Workbench checks")
    (description "Verified Gradle binaries for the Kotlin Multiplatform reference.")
    (license license:asl2.0)))

(manifest-add
 (specifications->manifest '("bash" "coreutils" "git" "openjdk:jdk" "node" "nss-certs"))
 (map package->manifest-entry
      (append (list gradle (load (string-append root "/../../../../browser.scm")))
              (if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain") '()
                  (list (load (string-append root "/check-inputs.scm")))))))
