#define WIN32_LEAN_AND_MEAN
#include "windows-registration.h"

#include "windows-service-path.h"
#include <iphlpapi.h>
#include <stdio.h>
#include <wchar.h>

static const wchar_t reserved_port_name[] = L"WorkbenchReservedPort";
static const wchar_t boot_key_name[] = L"WorkbenchPortReservation";
static const wchar_t token_name[] = L"Token";

static DWORD registration_failure(const char *step, DWORD error) {
    fprintf(stderr, "Windows service registration: %s (%lu)\n", step, (unsigned long)error);
    return error;
}

static DWORD check_boot_token(HKEY registration, ULONG64 token, BOOL replace) {
    HKEY boot;
    LSTATUS result = RegCreateKeyExW(registration, boot_key_name, 0, NULL, REG_OPTION_VOLATILE,
                                    KEY_QUERY_VALUE | KEY_SET_VALUE, NULL, &boot, NULL);
    if (result)
        return (DWORD)result;
    ULONG64 previous;
    DWORD size = sizeof(previous);
    result = RegGetValueW(boot, NULL, token_name, RRF_RT_REG_QWORD, NULL, &previous, &size);
    if (replace || result == ERROR_FILE_NOT_FOUND)
        result = RegSetValueExW(boot, token_name, 0, REG_QWORD, (const BYTE *)&token, sizeof(token));
    else if (!result && previous != token)
        result = ERROR_INVALID_OWNER;
    RegCloseKey(boot);
    return (DWORD)result;
}

static DWORD check_owned_reservation(HKEY registration, USHORT port) {
    DWORD reserved_port;
    DWORD size = sizeof(reserved_port);
    LSTATUS result = RegGetValueW(registration, NULL, reserved_port_name, RRF_RT_REG_DWORD,
                                  NULL, &reserved_port, &size);
    if (result)
        return (DWORD)result;
    if (reserved_port != port)
        return ERROR_INVALID_OWNER;
    // Windows can issue a new token for the same persistent reservation after reboot.
    ULONG64 token;
    DWORD error = LookupPersistentTcpPortReservation(htons(port), 1, &token);
    return error ? error : check_boot_token(registration, token, FALSE);
}

static DWORD owned_service(SC_HANDLE service, const wchar_t *command, HKEY registration, USHORT port) {
    union {
        QUERY_SERVICE_CONFIGW definition;
        BYTE storage[8192];
    } saved;
    DWORD used = 0;
    if (!QueryServiceConfigW(service, &saved.definition, sizeof(saved), &used))
        return GetLastError();
    if (saved.definition.dwServiceType != SERVICE_WIN32_OWN_PROCESS ||
        saved.definition.dwStartType != SERVICE_AUTO_START ||
        wcscmp(saved.definition.lpBinaryPathName, command) ||
        _wcsicmp(saved.definition.lpServiceStartName, L"LocalSystem"))
        return ERROR_INVALID_OWNER;
    return check_owned_reservation(registration, port);
}

static DWORD service_key(const wchar_t *name, HKEY *registration) {
    wchar_t key[128];
    if (swprintf(key, 128, L"SYSTEM\\CurrentControlSet\\Services\\%ls", name) < 0)
        return ERROR_INVALID_NAME;
    return (DWORD)RegOpenKeyExW(HKEY_LOCAL_MACHINE, key, 0, KEY_QUERY_VALUE | KEY_SET_VALUE | KEY_CREATE_SUB_KEY,
                               registration);
}

static DWORD register_service(SC_HANDLE manager, const wchar_t *name, const wchar_t *command, USHORT port) {
    ULONG64 owner = 0;
    DWORD error = CreatePersistentTcpPortReservation(htons(port), 1, &owner);
    if (error)
        return registration_failure("could not reserve the listener port", error);
    SC_HANDLE created = CreateServiceW(manager, name, name, DELETE | SERVICE_QUERY_CONFIG | SERVICE_QUERY_STATUS,
                                       SERVICE_WIN32_OWN_PROCESS, SERVICE_AUTO_START, SERVICE_ERROR_NORMAL, command,
                                       NULL, NULL, NULL, NULL, NULL);
    if (!created) {
        error = GetLastError();
        DeletePersistentTcpPortReservation(htons(port), 1);
        return registration_failure("could not create the service", error);
    }
    HKEY receipt;
    error = service_key(name, &receipt);
    if (!error) {
        error = check_boot_token(receipt, owner, TRUE);
        if (!error) {
            DWORD reserved_port = port;
            error = (DWORD)RegSetValueExW(receipt, reserved_port_name, 0, REG_DWORD,
                                          (const BYTE *)&reserved_port, sizeof(reserved_port));
        }
        if (!error)
            error = (DWORD)RegFlushKey(receipt);
        RegCloseKey(receipt);
    }
    if (error) {
        DeleteService(created);
        DeletePersistentTcpPortReservation(htons(port), 1);
        registration_failure("could not record ownership of the port reservation", error);
    }
    CloseServiceHandle(created);
    return error;
}

static DWORD unregister_service(SC_HANDLE service, HKEY registration, USHORT port) {
    SERVICE_STATUS_PROCESS current;
    DWORD required;
    if (!QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO, (BYTE *)&current, sizeof(current), &required))
        return GetLastError();
    if (current.dwCurrentState != SERVICE_STOPPED)
        return ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
    DWORD error = check_owned_reservation(registration, port);
    if (error)
        return error;
    error = DeletePersistentTcpPortReservation(htons(port), 1);
    if (error)
        return error;
    if (!DeleteService(service)) {
        error = GetLastError();
        ULONG64 owner;
        if (!CreatePersistentTcpPortReservation(htons(port), 1, &owner))
            check_boot_token(registration, owner, TRUE);
    }
    return error;
}

DWORD workbench_registration(const wchar_t *operation, const wchar_t *name, const wchar_t *worker_runtime,
                             const wchar_t *launcher, USHORT port) {
    size_t length = wcslen(name);
    if (!length || length > 64 ||
        wcsspn(name, L"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-") != length)
        return ERROR_INVALID_NAME;
    wchar_t executable[32768], command[32768];
    DWORD characters = GetModuleFileNameW(NULL, executable, 32768);
    if (!characters || characters >= 32768)
        return ERROR_INVALID_NAME;
    DWORD error = workbench_service_file(executable);
    if (!error)
        error = workbench_service_file(worker_runtime);
    if (!error)
        error = workbench_service_file(launcher);
    if (error)
        return error;
    if (swprintf(command, 32768, L"\"%ls\" service %ls \"%ls\" \"%ls\" %u",
                 executable, name, worker_runtime, launcher, (unsigned)port) < 0)
        return ERROR_INVALID_NAME;

    BOOL removing = !wcscmp(operation, L"unregister");
    BOOL registering = !wcscmp(operation, L"register");
    BOOL starting = !wcscmp(operation, L"start");
    BOOL stopping = !wcscmp(operation, L"stop");
    SC_HANDLE manager = OpenSCManagerW(NULL, NULL, SC_MANAGER_CONNECT | (registering ? SC_MANAGER_CREATE_SERVICE : 0));
    if (!manager) {
        error = GetLastError();
        if (error == ERROR_ACCESS_DENIED && registering)
            return registration_failure("cannot open the Service Control Manager; use an administrator terminal",
                                        error);
        return registration_failure("could not open the Service Control Manager", error);
    }
    DWORD access = SERVICE_QUERY_CONFIG | SERVICE_QUERY_STATUS | (removing ? DELETE : 0) |
                   (starting ? SERVICE_START : 0) | (stopping ? SERVICE_STOP : 0);
    SC_HANDLE service = OpenServiceW(manager, name, access);
    if (!service) {
        error = GetLastError();
        if (error == ERROR_SERVICE_DOES_NOT_EXIST && (removing || registering))
            error = removing ? NO_ERROR : register_service(manager, name, command, port);
        else
            registration_failure("could not open the requested service", error);
    } else {
        HKEY registration;
        error = service_key(name, &registration);
        if (!error) {
            error = owned_service(service, command, registration, port);
            if (error)
                registration_failure("could not verify the existing service and port reservation", error);
            if (!error && removing)
                error = unregister_service(service, registration, port);
            if (!error && starting && !StartServiceW(service, 0, NULL)) {
                error = GetLastError();
                if (error == ERROR_SERVICE_ALREADY_RUNNING)
                    error = NO_ERROR;
                else
                    registration_failure("could not start the installed service", error);
            }
            if (!error && stopping) {
                SERVICE_STATUS observed;
                if (!ControlService(service, SERVICE_CONTROL_STOP, &observed)) {
                    error = GetLastError();
                    if (error == ERROR_SERVICE_NOT_ACTIVE)
                        error = NO_ERROR;
                }
            }
            RegCloseKey(registration);
        } else {
            registration_failure("could not read the existing service registration key", error);
        }
        CloseServiceHandle(service);
    }
    CloseServiceHandle(manager);
    return error;
}
