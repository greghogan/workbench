ARG NIX_IMAGE
FROM ${NIX_IMAGE}
ARG NIX_RESOURCES
COPY flake.nix flake.lock /source/
RUN nix ${NIX_RESOURCES} --extra-experimental-features 'nix-command flakes' build \
    --no-update-lock-file --out-link /opt/apptainer path:/source#apptainer
