FROM node:24-trixie@sha256:6e5d4c38403930b420404f190be8563396dca2bd156a6cb4722707b0efcf6fc1 AS node-bootstrap
FROM ubuntu:26.04@sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db AS base
COPY --from=node-bootstrap /usr/local /usr/local
COPY --from=node-bootstrap /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN printf 'Acquire::Retries "3";\nAPT::Update::Error-Mode "any";\n' > /etc/apt/apt.conf.d/80workbench-retries \
    && apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt update \
    && apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt upgrade --no-install-recommends -y \
    && apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt install --no-install-recommends -y ca-certificates curl git gnupg python3 gcc g++ make musl-tools bubblewrap \
       bzip2 zip unzip xz-utils zstd pkg-config binutils libzstd1 libedit2 libncurses6 zlib1g liblzma5 libssl-dev libyaml-dev libffi-dev libxml2-dev libonig-dev zlib1g-dev libcurl4-openssl-dev autoconf \
       libglib2.0-0t64 libnspr4 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libdbus-1-3 \
       libx11-6 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libgbm1 libexpat1 libxcb1 libxkbcommon0 libudev1 libasound2t64 libatspi2.0-0t64 fonts-liberation \
    && mkdir -p /usr/local/share/workbench \
    && dpkg-query -W -f='${Package}\t${Version}\t${Architecture}\n' > /usr/local/share/workbench/os-packages.tsv \
    && rm -rf /var/lib/apt/lists/*
ENV WORKBENCH_DEVCONTAINER=1 WORKBENCH_PREPARED=1
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8
ENV XDG_CACHE_HOME=/opt/workbench/cache/xdg XDG_STATE_HOME=/opt/workbench/state
ENV WORKBENCH_CACHE_HOME=/opt/workbench/cache WORKBENCH_DATA_HOME=/opt/workbench/data WORKBENCH_STORAGE_ROOT=/opt/workbench/cache WORKBENCH_STORAGE_EXTERNAL=true \
    UV_CACHE_DIR=/opt/workbench/cache/uv UV_PYTHON_INSTALL_DIR=/opt/workbench/cache/uv-python/python \
    WORKBENCH_MAVEN_REPOSITORY=/opt/workbench/cache/downloads/maven WORKBENCH_COMPOSER_CACHE=/opt/workbench/cache/downloads/composer \
    GOMODCACHE=/opt/workbench/cache/go-mod GOCACHE=/tmp/go-build npm_config_cache=/opt/workbench/cache/npm PIP_CACHE_DIR=/opt/workbench/cache/pip \
    CARGO_HOME=/opt/workbench/cache/ci/cargo RUSTUP_HOME=/opt/workbench/cache/ci/rustup

FROM base AS acquisition
WORKDIR /tmp/preparation
COPY . .
ARG TARGETARCH
RUN --mount=type=secret,id=github_token,env=GH_TOKEN \
    --mount=type=cache,id=workbench-native-v2-${TARGETARCH},target=/opt/workbench,sharing=locked \
    node scripts/prepare-image-tools.mjs /prepared-installations.json \
    && node scripts/split-prepared-inputs.mjs --tools-only /opt/workbench /prepared-tools /prepared-installations.json

FROM base AS toolchain
COPY --from=acquisition --chown=ubuntu:ubuntu /prepared-tools /opt/workbench
# The selected Rust compiler is mounted by cross; these linkers use distribution-managed musl.
ENV CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=musl-gcc \
    CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=musl-gcc \
    CC_x86_64_unknown_linux_musl=musl-gcc CC_aarch64_unknown_linux_musl=musl-gcc

FROM acquisition AS preparation
RUN --mount=type=secret,id=github_token,env=GH_TOKEN \
    --mount=type=cache,id=workbench-native-v2-${TARGETARCH},target=/opt/workbench,sharing=locked \
    cp -a /prepared-tools/. /opt/workbench/ \
    && node scripts/prepare-development.mjs native --dependencies-only \
    && node scripts/split-prepared-inputs.mjs --dependencies-only /opt/workbench /prepared-dependencies

FROM toolchain AS development
COPY --from=preparation --chown=ubuntu:ubuntu /prepared-dependencies /opt/workbench
