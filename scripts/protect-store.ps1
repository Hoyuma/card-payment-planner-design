
#Requires -Version 7.0
param([Parameter(Mandatory)][ValidateSet('init','encode','decode')][string]$Operation)
$ErrorActionPreference = 'Stop'
if ($Operation -eq 'init') {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $root = [IO.Path]::GetFullPath($env:LOCALAPPDATA)
    for ($parent = [IO.DirectoryInfo]::new($root); $null -ne $parent; $parent = $parent.Parent) {
        if (-not $parent.Exists -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'UNSAFE_LOCAL_PATH'
        }
    }
    $folder = Join-Path $root 'CardPaymentPlanner-Phase1.1'
    if (-not (Test-Path -LiteralPath $folder)) {
        $security = [Security.AccessControl.DirectorySecurity]::new()
        $security.SetOwner($sid)
        $security.SetAccessRuleProtection($true, $false)
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $security.AddAccessRule($rule)
        [void][IO.FileSystemAclExtensions]::CreateDirectory($security, $folder)
    }
    $item = Get-Item -LiteralPath $folder -Force
    $acl = Get-Acl -LiteralPath $folder
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid -or
        $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or
        $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl' -or
        $rules[0].InheritanceFlags -ne 'ContainerInherit,ObjectInherit') {
        throw 'UNSAFE_STORAGE_ACL'
    }
    [Console]::Write('READY')
    exit
}
$incoming = [IO.MemoryStream]::new()
[Console]::OpenStandardInput().CopyTo($incoming)
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$entropy = [Text.Encoding]::UTF8.GetBytes('CardPaymentPlanner phase 1.1 store')
if ($Operation -eq 'encode') {
    $result = [Security.Cryptography.ProtectedData]::Protect($incoming.ToArray(), $entropy, $scope)
} else {
    $result = [Security.Cryptography.ProtectedData]::Unprotect($incoming.ToArray(), $entropy, $scope)
}
[Console]::OpenStandardOutput().Write($result, 0, $result.Length)
