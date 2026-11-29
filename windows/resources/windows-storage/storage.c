/* Same-volume publication for 64-bit Windows. Only the main process calls this helper.
   Use the documented Unicode Win32 ABI; the cross-build needs no CRT or Windows SDK. */
typedef unsigned short WCHAR;
typedef unsigned long DWORD;
typedef void *HANDLE;
_Static_assert(sizeof(WCHAR) == 2 && sizeof(DWORD) == 4 && sizeof(void *) == 8, "Win64 ABI required");
#define API __declspec(dllimport) __stdcall
API WCHAR *GetCommandLineW(void);
API WCHAR **CommandLineToArgvW(const WCHAR *, int *);
API int MoveFileExW(const WCHAR *, const WCHAR *, DWORD);
API int ReplaceFileW(const WCHAR *, const WCHAR *, const WCHAR *, DWORD, void *, void *);
API DWORD GetLastError(void);
API DWORD GetFileAttributesW(const WCHAR *);
API HANDLE LocalFree(HANDLE);
API void ExitProcess(DWORD);

static int word(const WCHAR *wide, const char *ascii) {
    while (*wide && *wide == (unsigned char)*ascii) { ++wide; ++ascii; }
    return *wide == 0 && *ascii == 0;
}

void storage_main(void) {
    int count = 0;
    WCHAR **args = CommandLineToArgvW(GetCommandLineW(), &count);
    DWORD status = 87; /* ERROR_INVALID_PARAMETER */
    if (args && count == 4 && (word(args[1], "install") || word(args[1], "publish"))) {
        const DWORD writeThrough = 8, replaceExisting = 1;
        DWORD flags = writeThrough | (word(args[1], "publish") ? replaceExisting : 0);
        status = MoveFileExW(args[2], args[3], flags) ? 0 : GetLastError();
    } else if (args && count == 5 && word(args[1], "replace")) {
        DWORD attributes = GetFileAttributesW(args[2]);
        if (attributes == 0xffffffffUL) status = GetLastError();
        else if (attributes & (0x1 | 0x10 | 0x400)) status = 5; /* read-only, directory, reparse point */
        else status = ReplaceFileW(args[2], args[3], args[4], 0, 0, 0) ? 0 : GetLastError();
    }
    if (args) LocalFree(args);
    ExitProcess(status);
}
