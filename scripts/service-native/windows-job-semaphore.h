#ifndef WORKBENCH_WINDOWS_JOB_SEMAPHORE_H
#define WORKBENCH_WINDOWS_JOB_SEMAPHORE_H

#include <windows.h>

DWORD workbench_job_semaphore(const wchar_t *name, const wchar_t *account, const wchar_t *limit);

#endif
