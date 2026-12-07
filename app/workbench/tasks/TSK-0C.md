---
status: Accepted
depends_on:
  - workbench-app:TSK-9
added_at: 2026-11-24T20:39:04.987Z
---

# TSK-C: Sign release archives and authenticate toolchain imports

## Review summary

Publish signed release archives and verified toolchain and development images. A developer can run checks inside a
prepared image or use an authenticated payload to install selected components, or all of them, on a compatible host.

## Publish and verify artifacts

Distribute one OpenPGP public certificate. Keep its primary private key offline and use it to certify two signing
subkeys. The release subkey authenticates published artifacts. The toolchain-import subkey authenticates the contents
available for host installation.

| Published artifact | What the release subkey signs | Where the signature goes                      |
| ------------------ | ----------------------------- | --------------------------------------------- |
| TAR or ZIP         | Exact archive bytes           | `<archive>.sig` beside the archive            |
| OCI image          | Platform manifest digest      | Registry attachment carried in offline export |

Application release archives use the exact-byte signature. Native toolchain and development archives also carry a
component index and manifests with detached OpenPGP signatures from the toolchain-import subkey. Build and qualify
images locally or through the separate image publication workflow, then sign the final image digest with the release
subkey. Verify that signature before running a published image. Carry the signature with the digest when mirroring the
image or exporting it as an OCI TAR.

### Archive formats and names

An artifact profile can select several compression variants. Build or export the configured set unless the caller
selects a single variant. Linux release, standalone toolchain, and development TAR archives default to gzip. Offline OCI
TAR exports default to no compression.

| Compression | Archive suffix |
| ----------- | -------------- |
| Gzip        | `.tar.gz`      |
| Bzip2       | `.tar.bz2`     |
| Zstandard   | `.tar.zst`     |
| None        | `.tar`         |

On macOS and Windows, ZIP profiles can select deflate, stored entries, or both. Deflate is the default and uses `.zip`.
The stored variant uses `-uncompressed.zip` so both can be published together.

Name official release archives `{app}-{version}-{os}-{arch}{archive-suffix}`. A profile can insert a fixed
`-{qualifier}` before the suffix. For example, `workbench-0.1.0-linux-x64-static.tar.zst` is distinct from the default
Linux x64 package. Verify and sign each variant's exact bytes. REL records each final archive's filename, URL, size, and
SHA-256. The release host serves the archives and their signature sidecars.

### Example delivery files

A gzip release would pair `workbench-0.1.0-linux-x64.tar.gz` with `workbench-0.1.0-linux-x64.tar.gz.sig`. A Zstandard
variant would have its own `.tar.zst` and `.tar.zst.sig`. REL lists one entry per archive.

```yaml
artifacts:
  - target: linux-x64
    file: workbench-0.1.0-linux-x64.tar.gz
    url: https://example.invalid/releases/v0.1.0/workbench-0.1.0-linux-x64.tar.gz
    bytes: 123456
    sha256: "<archive-sha256>"
```

## Run checks in prepared images

Mount the checkout in a prepared image. A toolchain image supplies installed tools and runtime libraries. A development
image also carries the project's locked dependencies for offline use. Ordinary hosted checks pull published toolchain
images and acquire those dependencies separately.

In `workbench/profiles.toml`, `development.default` names the profile Workbench uses when the developer has not selected
one. A profile's `workspace = "devcontainer"` runs checks inside its image. Developers can select a profile and
workspace locally with `workbench config set` or `workbench development use`.

Toolchain profiles can set `dependency_cache = "read-only"` or `dependency_cache = "read-write"` to mount matching
dependency directories from the host's configured Workbench cache. With read-only, run `workbench prepare` to fill the
cache separately. With read-write, the container can populate or update it through normal dependency acquisition when
online. Offline checks in either mode identify missing inputs. Omitting the setting leaves the dependency cache inside
the container.

## Import components onto a host

Import a native archive matching the host's operating system and architecture. When it carries original downloads, the
native installer uses them to install the tools. A native Linux OCI image can supply already-installed files directly to
the Workbench cache on a compatible Linux host.

Select one or more components, or install everything listed in the signed index in one operation. A component is one
installable unit such as a Go SDK, a separately pinned lint tool, or a supported dependency cache. A language may use
several components, and each component may use several original downloads.

The toolchain-import subkey signs the index and each component manifest. The manifest identifies the component's pin and
target, the SHA-256 of each original download, the files delivered, and its component and host requirements. Verify the
index, then verify the manifests and files for the requested components and their dependencies. The metadata and
signatures travel with the archive or image.

A native import payload carries `workbench-components.json` and `workbench-components.json.sig`. The index binds the
artifact kind, target, and profile inputs to component manifest paths and their SHA-256 digests. Each component manifest
also has an adjacent `.sig`. This abbreviated example describes an installed Go SDK.

```json
{
  "schema_version": 1,
  "id": "go-65efbc80fdc1fa2c",
  "version": "1.27.3",
  "target": "linux-x64",
  "payload": "installed",
  "roots": ["toolchains/go/1.27.3/linux-x64/<installation-id>"],
  "downloads": [{ "name": "go1.27.3.linux-amd64.tar.gz", "sha256": "<download-sha256>" }],
  "requires": [],
  "files": [
    {
      "path": "toolchains/go/1.27.3/linux-x64/<installation-id>/bin/go",
      "type": "file",
      "bytes": 123456,
      "mode": 493,
      "sha256": "<file-sha256>"
    }
  ]
}
```

## Delivery checklist

- [x] Add compression selection and verify the resulting archive variants.
- [x] Share publisher trust across artifact types and document local key generation, certificate distribution, signing
      subkey rotation, and revocation.
- [x] Verify detached release signatures during promotion and pinned Workbench acquisition. Deliver signed component
      indexes and manifests in native toolchain and development archives.
- [x] Embed signed component metadata in native OCI images, qualify and sign the final image, and support host
      installation of selected components or the complete import payload.
- [x] Support read-only and read-write host dependency caches for toolchain Dev Containers.

## Implementing-agent detail

- Reuse the publisher trust policy. Pin the primary fingerprint and the subkey authorized for each operation. Keep the
  certification key, encrypted backups, and revocation material offline. Give each signer its own secret subkey.
  Distribute the public certificate and fingerprints through a trusted channel and refresh offline trust after rotation
  or revocation.
- Give the maintainer the exact archives from successful release checks for local signing. Verify the complete set of
  signatures and match the archives to reviewed source, tag, and target before upload. Apply the same verification to
  manually supplied packages and tag-triggered promotion. Verify hosted bytes before recording REL and retry with the
  same verified bytes. Reuse archive verification in workbench-app:TSK-G. Record compression in the recipe and evidence,
  and use the same extraction bounds for all variants.
- Embed the signed component metadata before qualifying the final OCI image. Require the publisher to sign its immutable
  platform digest after qualification and before publication. `artifact publish` sends the image and proof to the
  registry. `artifact export` writes a local OCI TAR and carries the proof for offline use. Compressing that TAR
  preserves the signed OCI digest. Verify the OCI manifest, configuration, and layers during acquisition or import.
- Reuse CI's locked dependency preparation for toolchain Dev Containers. Match cache entries to the image platform and
  toolchain and the project's locked inputs. Mount only the needed Workbench-managed dependency directories, with the
  configured access mode. Keep tool installations and credentials outside these mounts. Give package managers private
  writable scratch where needed and coordinate cache updates and pruning with existing locks. Report unsupported cache
  layouts and mismatched existing containers.
- Store the signed component index, manifests, and signatures at the import payload's root. In an OCI image, that root
  is `/opt/workbench/cache`, which holds the installed files. Include source revision, profile and input identities, and
  relevant installer metadata. Record normalized paths, entry types, lengths, digests, modes, and link targets. Sort
  entries by path and encode the metadata with the JSON Canonicalization Scheme (RFC 8785).
- Bound reads and extraction. Verify each selected manifest against the signed index and verify its signature before
  trusting its entries. Check the pins, architecture, runtime compatibility, and required components before activating
  staged files through the existing cache installation path. Preserve required links and permissions within the payload.
  Retain upstream proofs where required. The download digests remain available when the original archives are absent
  from the image.

## Verification

- Verify release archives before extraction with an independent OpenPGP verifier. Exercise both ZIP modes, multiple TAR
  compressions, distinct names for alternate profiles, and a REL entry per archive. Reject incomplete or mismatched
  signature sets before upload. Exercise signed online acquisition and local import of a pinned Workbench release.
  Mirror an OCI image with its proof and verify the digest signature after recompressing an export.
- Run configured checks in the final development image against a fresh checkout with networking disabled and no host
  dependency cache mounted. Verify reuse without mutation in read-only mode and reuse by a new container in read-write
  mode. Exercise missing inputs offline, changed locks, incompatible image targets, and cache pruning during use.
- Exercise selected and complete imports from both native OCI image kinds into empty compatible host caches. Verify
  which components were installed and run the corresponding checks on the host offline. Exercise native archive imports
  with empty caches.
- Reject changed metadata, missing signatures, wrong or revoked subkeys, mismatched pins or targets, altered OCI blobs,
  duplicate paths, escaping links, changed payload files, and undeclared entries. Exercise interrupted import and
  publication retries.

## Implementation account

Compression selection and publisher trust are in place. The release rehearsal uses disposable OpenPGP keys and exercises
archive selection, signature checks, draft recovery, and release record creation. The extended Linux check retrieves
publisher proofs from a disposable OCI registry and verifies offline import. Native macOS and Windows CI cover both ZIP
modes.

Nix and Guix release jobs use matching verified toolchain images. Tagged builds use the same images when they need to
build new packages. Each package is verified independently on its target runner.

Native archives and OCI images share the signed component inventory. Pre-push and hosted acquisition verify the exact
published OCI digest. The publisher reuses a valid signature attachment on retry and can attach a proof to an existing
digest. Prepared registry tags retain their original digest until explicitly removed. Host import checks the full file
inventory of existing tool installations and preserves unrelated entries in shared caches. Docker loads the verified
layout directly from a stream.

Toolchain Dev Containers can mount the matching host dependency cache read-only or read-write. The cache is tied to the
prepared image and dependency inputs. Successful preparation makes it available for subsequent read-only use. A writable
session invalidates readiness and releases its container before another preparation can make the cache read-only.
