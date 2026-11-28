#define WIN32_LEAN_AND_MEAN
#include "windows-job-semaphore.h"
#include "windows-control.h"

#include <sddl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

static DWORD run_semaphore(HANDLE semaphore, unsigned long limit) {
    if (puts("ready") < 0 || fflush(stdout))
        return ERROR_WRITE_FAULT;
    char action[32];
    while (fgets(action, sizeof(action), stdin)) {
        unsigned long count;
        if (!strcmp(action, "take\n")) {
            DWORD waited = WaitForSingleObject(semaphore, 0);
            if (waited != WAIT_OBJECT_0 && waited != WAIT_TIMEOUT)
                return waited == WAIT_FAILED ? GetLastError() : ERROR_INVALID_STATE;
            count = waited == WAIT_OBJECT_0 ? 1 : 0;
        } else if (!strncmp(action, "add ", 4)) {
            char *end = NULL;
            count = strtoul(action + 4, &end, 10);
            if (!count || count > limit || strcmp(end, "\n"))
                return ERROR_INVALID_PARAMETER;
            if (!ReleaseSemaphore(semaphore, (LONG)count, NULL))
                return GetLastError();
        } else {
            return ERROR_INVALID_PARAMETER;
        }
        if (printf("%lu\n", count) < 0 || fflush(stdout))
            return ERROR_WRITE_FAULT;
    }
    return ferror(stdin) ? ERROR_READ_FAULT : NO_ERROR;
}

DWORD workbench_job_semaphore(const wchar_t *name, const wchar_t *account, const wchar_t *limit) {
    static const wchar_t prefix[] = L"Global\\Workbench-Workers-";
    const size_t prefix_length = (sizeof(prefix) / sizeof(prefix[0])) - 1;
    if (wcsncmp(name, prefix, prefix_length) || wcslen(name + prefix_length) != 65 ||
        name[prefix_length + 32] != L'-' ||
        wcsspn(name + prefix_length, L"0123456789abcdef-") != 65)
        return ERROR_INVALID_NAME;
    wchar_t *end = NULL;
    unsigned long maximum = wcstoul(limit, &end, 10);
    if (!maximum || maximum > 4096 || *end || !*account ||
        wcsspn(account, L"S-0123456789") != wcslen(account))
        return ERROR_INVALID_PARAMETER;
    BYTE self[SECURITY_MAX_SID_SIZE];
    DWORD error = workbench_process_sid(GetCurrentProcess(), self);
    if (error || !IsWellKnownSid(self, WinLocalSystemSid))
        return error ? error : ERROR_ACCESS_DENIED;

    /* The lease owner can wait for and return its slots. LocalSystem owns the object. */
    wchar_t permissions[256];
    if (swprintf(permissions, 256, L"O:SYD:P(A;;GA;;;SY)(A;;0x100002;;;%ls)", account) < 0)
        return ERROR_INVALID_SID;
    PSECURITY_DESCRIPTOR descriptor = NULL;
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(permissions, SDDL_REVISION_1, &descriptor, NULL))
        return GetLastError();
    SECURITY_ATTRIBUTES security = {sizeof(security), descriptor, FALSE};
    SetLastError(NO_ERROR);
    HANDLE semaphore = CreateSemaphoreW(&security, 0, (LONG)maximum, name);
    error = GetLastError();
    LocalFree(descriptor);
    if (!semaphore)
        return error;
    if (error != ERROR_ALREADY_EXISTS)
        error = run_semaphore(semaphore, maximum);
    CloseHandle(semaphore);
    return error;
}
