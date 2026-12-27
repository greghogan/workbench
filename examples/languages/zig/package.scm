(use-modules (gnu packages) (guix packages) (guix gexp) (guix build-system gnu)
             ((guix licenses) #:prefix license:))

(define root (dirname (current-filename)))

(package
  (name "workbench-count")
  (version "0.1.0")
  (source
   (local-file root "zig-reference-source" #:recursive? #t
               #:select? (lambda (file stat)
                           (or (member (basename file) '("build.zig" "build.zig.zon" "LICENSE" "src"))
                               (string-contains file "/src/")))))
  (build-system gnu-build-system)
  (arguments
   (list #:phases
         #~(modify-phases %standard-phases
             (delete 'configure)
             (replace 'build
               (lambda _
                 (setenv "ZIG_GLOBAL_CACHE_DIR" (string-append (getcwd) "/zig-global"))
                 (mkdir-p "packages")
                 (invoke "zig" "build" "--system" "packages" "-Doptimize=ReleaseSafe"
                         (string-append "-j" (number->string (parallel-job-count))) "--prefix" #$output)))
             (replace 'check
               (lambda* (#:key tests? #:allow-other-keys)
                 (when tests?
                   (invoke "zig" "build" "test" "--system" "packages"
                           (string-append "-j" (number->string (parallel-job-count)))))))
             (replace 'install
               (lambda _
                 (install-file "LICENSE" (string-append #$output "/share/licenses/workbench-zig-reference")))))))
  (native-inputs (list (specification->package "zig")))
  (synopsis "Count words in a text argument")
  (description "A Zig command and library for the Workbench language example.")
  (home-page "https://github.com/greghogan/workbench")
  (license license:asl2.0))
