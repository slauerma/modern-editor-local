/* Win64 declarations used by the SDK-free Mac cross-build (kernel32, shell32).
   Keep the SDK field order, C alignment and documented Win32 widths. */
typedef unsigned short WCHAR;
typedef unsigned long DWORD;
typedef unsigned long long SIZE_T;
typedef void *HANDLE;
typedef int BOOL;
#define API __declspec(dllimport) __stdcall
#define INVALID_HANDLE ((HANDLE)(SIZE_T)-1)
#define WAIT_TIMEOUT 258u
#define INFINITE 0xffffffffu
#define SYNCHRONIZE 0x00100000u
#define HANDLE_LIST 0x00020002u
#define JOB_LIST 0x0002000du
#define JOB_BASIC_ACCOUNTING 1u
#define JOB_EXTENDED_LIMITS 9u
#define JOB_KILL_ON_CLOSE 0x2000u

typedef struct {
    DWORD cb;
    WCHAR *reserved, *desktop, *title;
    DWORD x, y, width, height, columns, rows, fill, flags;
    unsigned short show, reservedCount;
    unsigned char *reservedBytes;
    HANDLE input, output, error;
} STARTUPINFO;
typedef struct { STARTUPINFO info; void *attributes; } STARTUPINFOEX;
typedef struct { HANDLE process, thread; DWORD pid, tid; } PROCESS_INFORMATION;
typedef struct {
    long long processTime, jobTime;
    DWORD flags;
    SIZE_T minWorkingSet, maxWorkingSet;
    DWORD processLimit;
    SIZE_T affinity;
    DWORD priority, schedulingClass;
} BASIC_LIMITS;
typedef struct {
    BASIC_LIMITS basic;
    unsigned long long counters[6];
    SIZE_T processMemory, jobMemory, peakProcess, peakJob;
} EXTENDED_LIMITS;
typedef struct {
    long long times[4];
    DWORD faults, totalProcesses, activeProcesses, terminatedProcesses;
} ACCOUNTING;
typedef struct { DWORD low, high; } FILE_TIME;
_Static_assert(sizeof(HANDLE) == 8 && sizeof(DWORD) == 4 && sizeof(WCHAR) == 2, "Win64 required");
_Static_assert(sizeof(STARTUPINFOEX) == 112 && sizeof(PROCESS_INFORMATION) == 24, "Win64 startup layout");
_Static_assert(sizeof(EXTENDED_LIMITS) == 144 && sizeof(ACCOUNTING) == 48, "Win64 job information layout");

API WCHAR *GetCommandLineW(void);
API WCHAR **CommandLineToArgvW(const WCHAR *, int *);
API DWORD GetLastError(void);
API void SetLastError(DWORD);
API HANDLE GetCurrentProcess(void);
API HANDLE OpenProcess(DWORD, BOOL, DWORD);
API BOOL GetProcessTimes(HANDLE, FILE_TIME *, FILE_TIME *, FILE_TIME *, FILE_TIME *);
API HANDLE GetStdHandle(DWORD);
API BOOL DuplicateHandle(HANDLE, HANDLE, HANDLE, HANDLE *, DWORD, BOOL, DWORD);
API BOOL WriteFile(HANDLE, const void *, DWORD, DWORD *, void *);
API HANDLE GetProcessHeap(void);
API void *HeapAlloc(HANDLE, DWORD, SIZE_T);
API HANDLE CreateEventW(void *, BOOL, BOOL, const WCHAR *);
API HANDLE OpenEventW(DWORD, BOOL, const WCHAR *);
API BOOL SetEvent(HANDLE);
API HANDLE CreateJobObjectW(void *, const WCHAR *);
API BOOL SetInformationJobObject(HANDLE, DWORD, void *, DWORD);
API BOOL QueryInformationJobObject(HANDLE, DWORD, void *, DWORD, DWORD *);
API BOOL TerminateJobObject(HANDLE, DWORD);
API BOOL InitializeProcThreadAttributeList(void *, DWORD, DWORD, SIZE_T *);
API BOOL UpdateProcThreadAttribute(void *, DWORD, SIZE_T, void *, SIZE_T, void *, SIZE_T *);
API BOOL CreateProcessW(const WCHAR *, WCHAR *, void *, void *, BOOL, DWORD, void *, const WCHAR *, STARTUPINFO *, PROCESS_INFORMATION *);
API DWORD WaitForSingleObject(HANDLE, DWORD);
API DWORD WaitForMultipleObjects(DWORD, const HANDLE *, BOOL, DWORD);
API BOOL GetExitCodeProcess(HANDLE, DWORD *);
API BOOL CloseHandle(HANDLE);
API void Sleep(DWORD);
API unsigned long long GetTickCount64(void);
__declspec(noreturn) API void ExitProcess(DWORD);
