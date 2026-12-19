;; Add interactive tools without retaining duplicate implicit build inputs.

(use-modules (gnu packages) (guix packages) (guix profiles))

(define toolchain-only? (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain"))

(define release (load (string-append (dirname (current-filename)) "/package.scm")))

(define development-inputs
  (if toolchain-only?
      (manifest '())
      (package->development-manifest release)))

;; Use the application's PHP package in both the toolchain and development profiles.
(define runtimes (map cadr (package-propagated-inputs release)))

(manifest-add
 (manifest-add
  development-inputs
  (manifest-entries
   (concatenate-manifests
    (list (packages->manifest runtimes)
          (specifications->manifest
           '("bash" "coreutils" "git" "gnupg" "node" "nss-certs" "unzip"))
          (specifications->manifest '("openssh" "rsync" "which" "less" "vim"))))))
 (if toolchain-only?
     '()
     (list (package->manifest-entry
            (load (string-append (dirname (current-filename)) "/check-inputs.scm"))))))
