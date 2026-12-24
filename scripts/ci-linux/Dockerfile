ARG BASE_IMAGE
FROM ${BASE_IMAGE}
RUN --mount=type=bind,source=sdk-packages,target=/tmp/sdk-packages \
    printf 'Acquire::Retries "3";\nAPT::Update::Error-Mode "any";\n' > /etc/apt/apt.conf.d/80workbench-retries \
    && apt-get update \
    && xargs -a /tmp/sdk-packages apt-get install --no-install-recommends -y ca-certificates curl git gnupg python3 perl \
       zip unzip xz-utils zstd libzstd1 libedit2 liblzma5 \
    && rm -rf /var/lib/apt/lists/*
COPY bootstrap.json node.asc bootstrap.py /tmp/bootstrap/
RUN python3 /tmp/bootstrap/bootstrap.py /tmp/bootstrap/bootstrap.json /opt/node \
    && cp -a /opt/node/. /usr/local/ \
    && rm -rf /opt/node /tmp/bootstrap
