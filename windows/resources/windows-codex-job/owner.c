/* A single invocation owns one Codex app-server and its descendants.
   No shell, no service, and no privileges above the invoking user. */
#include "win64.h"

#define OWNER_ERROR 0x4d450001u
#define OWNER_STOPPED 0x4d450002u
#define MAX_COMMAND 32767u
static WCHAR eventName[80], command[MAX_COMMAND];
static DWORD used;
static EXTENDED_LIMITS limits;
static STARTUPINFOEX startup;

static void fail(const char *stage) {
    DWORD code = GetLastError(), ignored, size = 0;
    char message[150], digits[10];
    const char *prefix = "Modern Editor Windows process owner: ";
    while (*prefix) message[size++] = *prefix++;
    while (*stage && size < 110) message[size++] = *stage++;
    message[size++] = ' '; message[size++] = '(';
    unsigned n = 0;
    do { digits[n++] = (char)('0' + code % 10); code /= 10; } while (code);
    while (n) message[size++] = digits[--n];
    message[size++] = ')'; message[size++] = '\n';
    WriteFile(GetStdHandle((DWORD)-12), message, size, &ignored, 0);
    ExitProcess(OWNER_ERROR);
}

static BOOL equals(const WCHAR *v, const char *s) {
    while (*s && *v == (unsigned char)*s) { ++v; ++s; }
    return *v == 0 && *s == 0;
}

static DWORD parsePid(const WCHAR *text) {
    DWORD pid = 0;
    while (*text) {
        unsigned digit = *text++ - '0';
        if (digit > 9 || pid > (0xffffffffu - digit) / 10) return 0;
        pid = 10 * pid + digit;
    }
    return pid;
}

static BOOL makeName(const WCHAR *nonce) {
    const char *prefix = "Local\\ModernEditor.CodexJob.";
    unsigned length = 0;
    while (*prefix) eventName[length++] = (WCHAR)*prefix++;
    for (unsigned i = 0; i < 36; ++i) {
        WCHAR c = nonce[i];
        if (i == 8 || i == 13 || i == 18 || i == 23) { if (c != '-') return 0; }
        else if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f')) return 0;
        eventName[length++] = c;
    }
    return nonce[36] == 0;
}

static void put(WCHAR c) {
    if (used >= MAX_COMMAND - 1) { SetLastError(206); fail("command too long"); }
    command[used++] = c;
}

/* All arguments are quoted using the Windows CRT backslash/quote convention,
   including the empty argument and a run of backslashes before its end. */
static void appendArgument(const WCHAR *text) {
    if (used) put(' ');
    put('"');
    for (;;) {
        unsigned slashes = 0;
        while (*text == '\\') { ++slashes; ++text; }
        if (!*text || *text == '"') slashes *= 2;
        while (slashes--) put('\\');
        if (!*text) break;
        if (*text == '"') put('\\');
        put(*text++);
    }
    put('"');
}

static HANDLE liveParent(DWORD pid) {
    HANDLE owner = OpenProcess(SYNCHRONIZE | 0x1000u, 0, pid);
    if (!owner) fail("open parent");
    FILE_TIME parentBirth, myBirth, exit, kernel, user;
    if (!GetProcessTimes(owner, &parentBirth, &exit, &kernel, &user) ||
        !GetProcessTimes(GetCurrentProcess(), &myBirth, &exit, &kernel, &user)) fail("check parent identity");
    if (parentBirth.high > myBirth.high || (parentBirth.high == myBirth.high && parentBirth.low > myBirth.low) ||
        WaitForSingleObject(owner, 0) != WAIT_TIMEOUT) {
        SetLastError(109); fail("parent already exited");
    }
    return owner;
}

static DWORD run(DWORD parentPid, int count, WCHAR **argv) {
    HANDLE owner = liveParent(parentPid);
    SetLastError(0);
    HANDLE stop = CreateEventW(0, 1, 0, eventName);
    if (!stop || GetLastError() == 183) fail("create unique stop event");
    HANDLE job = CreateJobObjectW(0, 0);
    if (!job) fail("create job");
    limits.basic.flags = JOB_KILL_ON_CLOSE;
    if (!SetInformationJobObject(job, JOB_EXTENDED_LIMITS, &limits, sizeof limits)) fail("protect job lifetime");

    SIZE_T bytes = 0;
    InitializeProcThreadAttributeList(0, 2, 0, &bytes);
    startup.attributes = bytes ? HeapAlloc(GetProcessHeap(), 0, bytes) : 0;
    if (!startup.attributes || !InitializeProcThreadAttributeList(startup.attributes, 2, 0, &bytes)) fail("create process attributes");
    HANDLE pipes[3], self = GetCurrentProcess();
    for (unsigned i = 0; i < 3; ++i) {
        HANDLE h = GetStdHandle((DWORD)-10 - i);
        if (!h || h == INVALID_HANDLE || !DuplicateHandle(self, h, self, &pipes[i], 0, 1, 2)) fail("prepare standard pipes");
    }
    if (!UpdateProcThreadAttribute(startup.attributes, 0, HANDLE_LIST, pipes, sizeof pipes, 0, 0) ||
        !UpdateProcThreadAttribute(startup.attributes, 0, JOB_LIST, &job, sizeof job, 0, 0)) fail("attach handle and job lists");
    startup.info.cb = sizeof startup;
    startup.info.flags = 0x100u; /* STARTF_USESTDHANDLES */
    startup.info.input = pipes[0]; startup.info.output = pipes[1]; startup.info.error = pipes[2];
    const WCHAR *exe = argv[4];
    if (!((exe[0] && exe[1] == ':' && (exe[2] == '\\' || exe[2] == '/')) || (exe[0] == '\\' && exe[1] == '\\'))) {
        SetLastError(87); fail("absolute program path required");
    }
    for (int i = 4; i < count; ++i) appendArgument(argv[i]);
    HANDLE before[2] = { owner, stop };
    DWORD ready = WaitForMultipleObjects(2, before, 0, 0);
    if (ready == 0) return 0;
    if (ready == 1) return OWNER_STOPPED;
    if (ready != WAIT_TIMEOUT) fail("check owner before launch");
    PROCESS_INFORMATION child;
    if (!CreateProcessW(exe, command, 0, 0, 1, 0x08080000u, 0, 0, &startup.info, &child))
        fail("launch program in job"); /* CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT */
    CloseHandle(child.thread);
    for (unsigned i = 0; i < 3; ++i) CloseHandle(pipes[i]);

    HANDLE handles[3] = { child.process, owner, stop };
    DWORD wake = WaitForMultipleObjects(3, handles, 0, INFINITE), code = 0;
    if (wake > 2) fail("wait for root or owner");
    if (wake == 0 && !GetExitCodeProcess(child.process, &code)) fail("read root result");

    /* The root may exit with descendants still holding stdio. Confirm all owned
       processes have exited before publishing an ordinary supervisor exit. */
    if (!TerminateJobObject(job, 1)) fail("terminate owned processes");
    unsigned long long deadline = GetTickCount64() + 3000;
    for (;;) {
        ACCOUNTING state;
        if (!QueryInformationJobObject(job, JOB_BASIC_ACCOUNTING, &state, sizeof state, 0)) fail("verify owned process count");
        if (state.activeProcesses == 0) break;
        if (GetTickCount64() >= deadline) { SetLastError(1460); fail("wait for empty job"); }
        Sleep(10);
    }
    return wake == 2 ? OWNER_STOPPED : code;
}

/* The control process never kills by PID. It waits for the matching unique
   event, or the supervisor's exit if the app-server stopped on stdin EOF. */
static DWORD signalStop(DWORD pid) {
    HANDLE supervisor = OpenProcess(SYNCHRONIZE, 0, pid);
    if (!supervisor) { if (GetLastError() == 87) return 0; fail("open supervisor"); }
    unsigned long long deadline = GetTickCount64() + 2500;
    for (;;) {
        if (WaitForSingleObject(supervisor, 0) == 0) return 0;
        HANDLE event = OpenEventW(2, 0, eventName); /* EVENT_MODIFY_STATE */
        if (event) { if (!SetEvent(event)) fail("signal stop"); return 0; }
        if (GetLastError() != 2) fail("open stop event");
        if (GetTickCount64() >= deadline) { SetLastError(1460); fail("wait for stop event"); }
        Sleep(10);
    }
}

void owner_main(void) {
    int count = 0;
    WCHAR **args = CommandLineToArgvW(GetCommandLineW(), &count);
    if (count >= 4 && args) {
        DWORD pid = parsePid(args[2]);
        if (pid && makeName(args[3])) {
            if (count >= 5 && equals(args[1], "run")) ExitProcess(run(pid, count, args));
            if (count == 4 && equals(args[1], "stop")) ExitProcess(signalStop(pid));
        }
    }
    SetLastError(87); fail("invalid invocation");
}
