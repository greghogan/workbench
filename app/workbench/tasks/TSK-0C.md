---
status: Accepted
depends_on:
  - workbench-app:TSK-9
added_at: 2026-11-24T20:39:04.987Z
---

# TSK-C: Sign release archives and authenticate toolchain imports

## Review summary

Sign verified official releases, native toolchain and development archives, and host-import manifests for OCI images.
Use one OpenPGP publisher certificate with an offline certification key and separate release and toolchain-import
signing subkeys. Maintainers generate and manage these keys locally with GnuPG.

For Workbench releases, CI builds and verifies each archive. The maintainer signs the exact CI archives locally and
supplies the detached signatures to the release workflow. The workflow verifies the complete set before uploading any
archive or signature.

| Artifact                                | Bytes signed         | Signature storage                                    |
| --------------------------------------- | -------------------- | ---------------------------------------------------- |
| Official release archive                | Complete archive     | `<archive>.sig` beside the release download          |
| Native toolchain or development archive | Complete archive     | `<archive>.sig` beside the archive                   |
| OCI toolchain or development image      | Host-import manifest | With the manifest in the registry and offline export |

An artifact profile can select several compressions for an archive format. A build or export produces the selected
variants unless the caller chooses a single configured variant.

Linux release, standalone toolchain, and development TAR archives default to gzip. Offline OCI exports default to
uncompressed TAR. Both support these options.

| Compression | Archive suffix |
| ----------- | -------------- |
| Gzip        | `.tar.gz`      |
| Bzip2       | `.tar.bz2`     |
| Zstandard   | `.tar.zst`     |
| None        | `.tar`         |

For ZIP on macOS and Windows, profiles can select deflate, no compression (stored entries), or both. Deflate is the
default and uses `.zip`. The uncompressed variant uses `-uncompressed.zip` so both versions can be published together.

Name official release archives `{app}-{version}-{os}-{arch}{archive-suffix}`, using the release target's OS and
architecture. The archive suffix identifies the format and compression, such as `.tar.gz`, `.tar.zst`, `.zip`, or
`-uncompressed.zip`. A profile may declare a fixed `-{qualifier}` before the suffix to distinguish alternate builds, as
in `workbench-0.1.0-linux-x64-static.tar.zst`.

Verify each variant before publication. Sign each release and native toolchain or development archive separately. Append
`.sig` to the complete archive filename and deliver the signature beside that archive.

An offline OCI export carries `image.oci.tar` (with a compression suffix when selected), `host-import.json`, and
`host-import.json.sig`. The signed JSON identifies the platform manifest by digest and lists the files intended for host
installation. The platform manifest in turn identifies the stored config and layers by digest. Compressing the outer TAR
preserves those bytes, digests, and the host-import signature. This chain can be verified offline using an OpenPGP
verifier and SHA-256 tools before installing Workbench.

Recipients can verify archive signatures before installing Workbench using an independent OpenPGP verifier, the
separately authenticated publisher certificate, and the authorized signing subkey fingerprint. Workbench also checks the
installation contents and host compatibility before cache activation.

## Example delivery files

**Official release.** Publish `workbench-0.1.0-linux-x64.tar.gz` with `workbench-0.1.0-linux-x64.tar.gz.sig`. A zstd
variant of the same release uses `.tar.zst` and `.tar.zst.sig`. The REL record lists each archive separately.

```yaml
artifacts:
  - target: linux-x64
    file: workbench-0.1.0-linux-x64.tar.gz
    url: https://example.invalid/releases/v0.1.0/workbench-0.1.0-linux-x64.tar.gz
    bytes: 123456
    sha256: "<archive-sha256>"
```

**Standalone toolchain.** Deliver `toolchain-linux-x64.tar.gz` with `toolchain-linux-x64.tar.gz.sig`. The archive
includes an installation manifest.

```json
{
  "target": "linux-x64",
  "files": [{"path": "downloads/node-linux-x64.tar.xz", "sha256": "<file-sha256>"}]
}
```

**OCI image.** Deliver `host-import.json` and `host-import.json.sig` with `image.oci.tar`. The signed JSON names the
platform manifest digest and identifies the files to extract from the verified layers.

```json
{
  "target": "linux-x64",
  "imageDigest": "sha256:<platform-manifest-sha256>",
  "files": [{"path": "opt/workbench/cache/downloads/node-linux-x64.tar.xz", "sha256": "<file-sha256>"}]
}
```

Manifest excerpts are formatted for reading and use placeholder digests.

## Delivery checklist

- [x] Add compression selection and verify the resulting archive variants.
- [x] Share signature verification and publisher trust configuration across artifact types. Document local key
      generation, certificate distribution, signing subkey rotation, and revocation.
- [x] Sign and publish each official release archive through the shared publisher. Pass signatures from the local signer
      to the Workbench release workflow and document verification before installation.
- [x] Verify native toolchain and development archive signatures during import. Publish signed OCI host-import manifests
      and use the same installer to activate verified toolchains from offline images in each supported export encoding.

## Implementing-agent detail

- Include the selected compression in the output recipe and verification evidence. Validate format and compression
  before building. Use bounded decompression and the same extraction checks for every supported encoding.
- Document generating a certification-only primary key and two signing subkeys with GnuPG. Keep the primary key and
  encrypted backups offline with the revocation material. Export the public certificate and distribute its fingerprint
  through a trusted channel. Provision only the corresponding secret subkey to each signer. Workbench uses the
  configured GnuPG keyring and signer. Pin the primary fingerprint and the authorized subkey per operation. Document
  replacing these pins and refreshing the trusted certificate for offline recipients after rotation or revocation.
- For Workbench, use the selected successful Checks run as the source of both the archives offered for local signing and
  the archives loaded by the publisher. Provide the maintainer with the final filenames and verified digests. The
  release workflow receives the signatures and uses the pinned public certificate and release signing subkey
  fingerprint. Match all archives to the tag, source revision, target, and verified SHA-256. Verify every matching
  signature before upload. Use the same checks for hand-supplied verified archives and tag-triggered publication.
- Verify the hosted archives and signatures before writing REL. Record each installable archive by target and filename,
  with its URL and SHA-256. Validate filename qualifiers and detect conflicts before upload. Derive each signature URL
  by appending `.sig` to the archive URL. Retry delivery with the same archive and signature bytes.
- Sign native toolchain and development archives with the toolchain-import subkey after verification. Discover the
  adjacent signature from the archive path and verify the complete archive before extraction. Verify the entries against
  the embedded manifest in private staging and check host compatibility before activation.
- Encode the Workbench-owned host-import JSON using the JSON Canonicalization Scheme (RFC 8785). Sort unordered file
  entries by path and preserve the order of arrays whose sequence carries meaning. Sign the emitted UTF-8 bytes and
  verify the received bytes before parsing. The existing embedded archive manifest is authenticated as part of the
  archive. Preserve OCI metadata and blobs byte for byte.
- Bind the selected files, their digests, modes and links, the source revision, target, recipe, upstream provenance, and
  verification to the platform image digest. Publish the host-import manifest and its signature together as a registry
  referrer for that digest. Verify the signature and OCI digests before reading the selected files from the layers.
  Stage the files and verify their contents and host compatibility before activation. Preserve the previous usable
  toolchain if import fails.

## Verification

Verify release, native toolchain, and native development archive signatures with an independent OpenPGP verifier on a
host without Workbench. Exercise the release workflow with signatures made locally from a selected Checks run. An
incomplete set or a signature for different archive bytes must prevent all uploads.

Exercise publication with two TAR compressions for one target, both ZIP modes for another, and two profiles with the
same target and compression. Verify distinct archive filenames, matching signature filenames, and separate REL entries.
Confirm that another variant's signature fails verification. Exercise both native archive import kinds with empty caches
and cover each supported TAR compression and ZIP mode. Verify offline host import from both OCI image kinds and confirm
that recompression preserves internal digests and the host-import signature.

Confirm that equivalent unordered manifest inputs produce identical bytes and that changing even the signed JSON's
whitespace invalidates its signature.

Reject missing signatures, the other operation's signing subkey, revoked subkeys in the trusted certificate, changed
archives, inconsistent embedded manifests, altered OCI blobs, and a mismatched platform digest. Exercise an interrupted
import and a publication retry using identical signed bytes.

## Implementation account

The publisher verifies the signatures for each configured target’s npm tarball and optional ZIP before uploading a
release. Verified native archive contents and their signatures are checked before activation. OCI host import reads
original downloads, acquisition proofs, and selected dependency files, then delegates qualification to the native
archive installer. Image recipes must retain those inputs. OCI layout and filesystem digests bind the original layers,
while the host inventory lists only regular files that the native installer can restore. OCI import qualifies the
authenticated files directly and packs them once for retention. Interrupted export can reuse completed, verified image
archives. Compression variants share format-independent release preparation and retain separate verification and
signatures.

Nix and Guix release jobs use matching verified toolchain images. Tagged builds use the same images when they need to
build new packages. Each finished package is verified independently on its target runner.

The release rehearsal uses disposable OpenPGP keys and exercises archive selection, signature checks, draft recovery,
and release record creation. The extended Linux check retrieves signed manifest attachments from a disposable OCI
registry and restores toolchain and development inputs after shutting down the registry. Native macOS and Windows CI
build, sign, and import both ZIP modes. An authorized release exercises the live GitHub upload.
