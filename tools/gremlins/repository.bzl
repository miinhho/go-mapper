"""Fetch the upstream Gremlins executable for the Bazel host."""

load("@bazel_lib//lib:repo_utils.bzl", "repo_utils")

_VERSION = "0.9.2"
_SHA256 = {
    "darwin_amd64": "413df33fcae5915d682afe55c8f743628955fb8e03d7eb5c927c55ee6469bc51",
    "darwin_arm64": "667c2f90341a474d616f6057cd474d3a4201bdd69acbb5cc0708f1f3da72365b",
    "linux_amd64": "51a3e4e62d8b4ab62026464202a96a9c2e1ccc08737b3e79e2e9c78313e09686",
    "linux_arm64": "766317ba80ec094db7f1a2d0ea2ff6a5b7f9587012b9cc10017f8d2b0f1443d9",
    "windows_amd64": "eb760648cf21e2db221fdaa30e5428a7c1551c9bd4dd4e1c2e924246608c4435",
    "windows_arm64": "44979b26e2e208cc23a3270853a42bbc9dab5686eb57f4956f391951abb61ae4",
}

def _gremlins(ctx):
    platform = repo_utils.platform(ctx)
    ctx.download_and_extract(
        url = "https://github.com/go-gremlins/gremlins/releases/download/v%s/gremlins_%s_%s.tar.gz" % (_VERSION, _VERSION, platform),
        sha256 = _SHA256[platform],
    )
    binary = "gremlins.exe" if repo_utils.is_windows(ctx) else "gremlins"
    ctx.file("BUILD.bazel", 'filegroup(name = "bin", srcs = ["%s"], visibility = ["//visibility:public"])' % binary)

gremlins = repository_rule(implementation = _gremlins)
