FROM golang:1.27.1-trixie AS go
FROM node:24.22.1-trixie

COPY --from=go /usr/local/go /usr/local/go
ENV GOROOT=/usr/local/go \
    PATH=/usr/local/go/bin:$PATH

RUN npm install --global @bazel/bazelisk@1.28.1 pnpm@10.34.10
WORKDIR /workspace
COPY .bazelversion ./
RUN bazel --version
