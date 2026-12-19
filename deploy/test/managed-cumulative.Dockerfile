FROM docker:cli AS docker

FROM node:22.22.3-bookworm-slim
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins/ /usr/local/libexec/docker/cli-plugins/
RUN apt-get update \
    && apt-get install --yes --no-install-recommends bash ca-certificates curl git iproute2 \
       mariadb-client openssl passwd util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=0755 deploy/test/fakes/systemctl /usr/local/bin/systemctl
WORKDIR /repo
