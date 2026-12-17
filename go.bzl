load("@rules_go//go:def.bzl", "go_library")

def runtime_inputs():
    package = native.package_name()

    # glob stops at package boundaries, so each subpackage supplies its own files.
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

def _validate_runtime_deps(ctx):
    go = ctx.toolchains["@rules_go//go:toolchain"].sdk.go
    mod = ctx.actions.declare_file(ctx.label.name + "/go.mod")
    manifest = ctx.actions.declare_file(ctx.label.name + "/vendor/modules.txt")
    stamp = ctx.actions.declare_file(ctx.label.name + ".ok")

    ctx.actions.expand_template(
        template = ctx.file.go_mod,
        output = mod,
        substitutions = {},
    )
    ctx.actions.expand_template(
        template = ctx.file.manifest,
        output = manifest,
        substitutions = {},
    )

    ctx.actions.run_shell(
        inputs = [mod, manifest],
        tools = [go],
        outputs = [stamp],
        arguments = [go.path, mod.dirname, stamp.path],
        command = '"$1" -C "$2" list -mod=vendor -m > "$3"',
        env = {
            "GOTOOLCHAIN": "local",
            "GOWORK": "off",
            "GOPROXY": "off",
        },
        toolchain = "@rules_go//go:toolchain",
        mnemonic = "CheckRuntimeDeps",
        progress_message = "Checking worker dependencies against go.mod",
    )
    return [DefaultInfo(files = depset([stamp]))]

validate_runtime_deps = rule(
    implementation = _validate_runtime_deps,
    attrs = {
        "go_mod": attr.label(allow_single_file = True, mandatory = True),
        "manifest": attr.label(allow_single_file = True, mandatory = True),
    },
    toolchains = ["@rules_go//go:toolchain"],
)
