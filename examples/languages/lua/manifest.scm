(use-modules (gnu packages) (guix packages) (guix profiles) (guix gexp)
             (guix build-system gnu) ((guix licenses) #:prefix license:))

(define root (dirname (current-filename)))
(define lua (specification->package "lua@5.4"))
(define inputs (load (string-append root "/check-inputs.scm")))

(define tools
  (package
    (name "workbench-lua-tools")
    (version "1")
    (source (local-file (string-append root "/scripts/install-dev-tools.sh")))
    (build-system gnu-build-system)
    (arguments
     (list #:phases
           #~(modify-phases %standard-phases
               (delete 'unpack)
               (delete 'configure)
               (delete 'build)
               (delete 'check)
               (replace 'install
                 (lambda* (#:key inputs #:allow-other-keys)
                   (invoke "sh" #$source #$output (search-input-file inputs "/bin/lua")
                           (search-input-file inputs "/bin/sh")
                           (string-append #$(this-package-native-input "workbench-check-inputs")
                                          "/share/workbench/check-inputs")))))))
    (native-inputs (list lua inputs (specification->package "unzip")))
    (synopsis "Pinned LuaRocks and StyLua for Workbench checks")
    (description "Use LuaRocks with the profile's Lua interpreter and the verified formatter.")
    (home-page "https://github.com/greghogan/workbench")
    (license (list license:expat license:asl2.0))))

(manifest-add
 (specifications->manifest
 '("bash" "coreutils" "findutils" "gcc-toolchain" "cmake" "ninja"
    "git" "gzip" "node" "zip" "unzip" "tar" "which"))
 (map package->manifest-entry
      (append (list lua tools)
              (if (equal? (getenv "WORKBENCH_ARTIFACT_KIND") "toolchain") '() (list inputs)))))
