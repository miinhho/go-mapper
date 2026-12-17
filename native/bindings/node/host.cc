#include <windows.h>
#include <delayimp.h>
#include <cstring>

// Like node-gyp's win_delay_load_hook, resolve Node imports against the
// running executable even when it has been renamed. Its hook is MSVC-only.
static FARPROC WINAPI loadHost(unsigned event, DelayLoadInfo* info) {
    if (event == dliNotePreLoadLibrary && _stricmp(info->szDll, "node.exe") == 0) {
        return reinterpret_cast<FARPROC>(GetModuleHandleW(nullptr));
    }
    return nullptr;
}

PfnDliHook __pfnDliNotifyHook2 = loadHost;
