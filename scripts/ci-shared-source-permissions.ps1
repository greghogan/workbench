param(
    [Parameter(Mandatory)][string]$Inventory,
    [Parameter(Mandatory)][string]$State,
    [switch]$Restore
)

$ErrorActionPreference = 'Stop'
$access = [System.Security.AccessControl.AccessControlSections]::Access
if ($Restore) {
    $lines = [System.IO.File]::ReadAllLines($State)
    [Array]::Reverse($lines)
    $failures = 0
    foreach ($line in $lines) {
        try {
            $entry = ConvertFrom-Json -InputObject $line
            $acl = Get-Acl -LiteralPath $entry.path
            $acl.SetSecurityDescriptorSddlForm($entry.permissions, $access)
            Set-Acl -LiteralPath $entry.path -AclObject $acl
        } catch {
            $failures++
            Write-Warning $_.Exception.Message
        }
    }
    if ($failures) { throw "Could not restore $failures checkout permissions" }
    return
}

$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$rights = [System.Security.AccessControl.FileSystemRights]'WriteData, AppendData, WriteAttributes, WriteExtendedAttributes, Delete, DeleteSubdirectoriesAndFiles'
$rule = [System.Security.AccessControl.FileSystemAccessRule]::new($user, $rights, 'Deny')
$paths = ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($Inventory))
$journal = [System.IO.File]::AppendText($State)
$journal.AutoFlush = $true
try {
    foreach ($path in $paths) {
        $acl = Get-Acl -LiteralPath $path
        $entry = @{ path = $path; permissions = $acl.GetSecurityDescriptorSddlForm($access) }
        $journal.WriteLine((ConvertTo-Json -InputObject $entry -Compress))
        # Existing files may have their own explicit grants. Deny writes on each source entry.
        $acl.AddAccessRule($rule)
        Set-Acl -LiteralPath $path -AclObject $acl
    }
} finally {
    $journal.Dispose()
}
