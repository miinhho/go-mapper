{
  "targets": [
    {
      "target_name": "gm_queue",
      "type": "shared_library",
      "product_prefix": "",
      "sources": ["queue.cc"],
      "defines": ["GM_BUILD_QUEUE"],
      "include_dirs": ["<!(node -p \"process.env.BOOST_ROOT\")"],
      "cflags_cc!": ["-fno-exceptions"],
      "xcode_settings": {"GCC_ENABLE_CPP_EXCEPTIONS": "YES", "DYLIB_INSTALL_NAME_BASE": "@loader_path"},
      "msvs_settings": {"VCCLCompilerTool": {"ExceptionHandling": 1}},
      "win_delay_load_hook": "false",
      "conditions": [["OS=='linux'", {"libraries": ["-lrt", "-pthread"]}]]
    },
    {
      "target_name": "shm",
      "dependencies": ["gm_queue"],
      "sources": ["shm.cc"],
      "defines": ["NAPI_VERSION=8"],
      "conditions": [["OS=='linux'", {"ldflags": ["-Wl,-rpath=\\$ORIGIN/"]}]]
    }
  ]
}
