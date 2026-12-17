"""Go libraries and worker packaging."""

load("@rules_go//go:def.bzl", "go_library")

def runtime_inputs():
    """Include each subpackage's :sources because glob stops at package boundaries."""
    package = native.package_name()
    children = [
        "//%s/%s:sources" % (package, child)
        for child in native.subpackages(include = ["**"], allow_empty = True)
    ]
    licenses = native.glob(
        ["**/COPYING*", "**/LICENSE*", "**/NOTICE*", "**/PATENTS"],
        allow_empty = True,
    )
    return children + licenses

def mapper_go_library(name, srcs, embedsrcs = [], **kwargs):
    """Gazelle uses this macro in place of go_library to create :sources for each package."""
    go_library(name = name, srcs = srcs, embedsrcs = embedsrcs, **kwargs)

    # Worker builds may target a different platform or use different build tags,
    # so the bundle needs all non-test Go files.
    sources = native.glob(["*.go"], exclude = ["*_test.go"]) + embedsrcs
    if native.package_name().startswith("internal/runtime/"):
        sources = sources + runtime_inputs()

    native.filegroup(
        name = "sources",
        srcs = sources,
        visibility = ["//visibility:public"],
    )
