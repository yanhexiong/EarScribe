[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

$native = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ListeningHardware {
    [DllImport("kernel32.dll")]
    public static extern bool IsProcessorFeaturePresent(uint feature);
    [DllImport("dxgi.dll")]
    private static extern int CreateDXGIFactory1(ref Guid iid, out IntPtr factory);
    [DllImport("d3d12.dll")]
    private static extern int D3D12CreateDevice(IntPtr adapter, uint level, ref Guid iid, IntPtr device);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int EnumAdapters(IntPtr factory, uint index, out IntPtr adapter);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetDesc(IntPtr adapter, out AdapterDesc desc);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int QueryInterface(IntPtr obj, ref Guid iid, out IntPtr result);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct AdapterDesc {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Name;
        public uint Vendor, Device, Subsystem, Revision;
        public UIntPtr DedicatedVideo, DedicatedSystem, SharedSystem;
        public long AdapterLuid;
        public uint Flags;
    }
    public sealed class Adapter {
        public string Name { get; set; }
        public uint Vendor { get; set; }
        public uint Device { get; set; }
        public uint Subsystem { get; set; }
        public ulong Dedicated { get; set; }
        public uint Index { get; set; }
        public bool Dx12 { get; set; }
    }
    private static T Method<T>(IntPtr obj, int slot) where T : Delegate {
        return Marshal.GetDelegateForFunctionPointer<T>(Marshal.ReadIntPtr(Marshal.ReadIntPtr(obj), slot * IntPtr.Size));
    }
    public static Adapter[] Adapters() {
        var result = new List<Adapter>();
        var factoryId = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
        if (CreateDXGIFactory1(ref factoryId, out IntPtr factory) < 0) return result.ToArray();
        try {
            var enumerate = Method<EnumAdapters>(factory, 7);
            var deviceId = new Guid("189819f1-1db6-4b57-be54-1821339b85f7");
            for (uint index = 0; index < 64 && enumerate(factory, index, out IntPtr adapter) >= 0; index++) {
                try {
                    // All Windows display adapters support IDXGIAdapter1.
                    var adapterId = new Guid("29038f61-3839-4626-91fd-086879011a05");
                    if (Method<QueryInterface>(adapter, 0)(adapter, ref adapterId, out IntPtr v1) < 0) continue;
                    try {
                        if (Method<GetDesc>(v1, 10)(v1, out AdapterDesc desc) < 0 || (desc.Flags & 3) != 0) continue;
                        result.Add(new Adapter {
                            Name = desc.Name, Vendor = desc.Vendor, Device = desc.Device,
                            Subsystem = desc.Subsystem, Dedicated = desc.DedicatedVideo.ToUInt64(),
                            Index = index, Dx12 = D3D12CreateDevice(adapter, 0xb000, ref deviceId, IntPtr.Zero) >= 0
                        });
                    } finally { Marshal.Release(v1); }
                } finally { Marshal.Release(adapter); }
            }
        } finally { Marshal.Release(factory); }
        return result.ToArray();
    }
}
'@
Add-Type -TypeDefinition $native
$adapters = try { [ListeningHardware]::Adapters() } catch { @() }
$cpuList = @(Get-CimInstance -ClassName Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors)
$os = Get-CimInstance -ClassName Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory
$hardwareDisk = $env:LISTENING_HARDWARE_DISK
$disk = try { [IO.DriveInfo]::new([IO.Path]::GetPathRoot([IO.Path]::GetFullPath($hardwareDisk))).AvailableFreeSpace / 1GB } catch { $null }
$displayRows = @(Get-CimInstance -Query "SELECT Name,PNPDeviceID,DriverVersion FROM Win32_VideoController")
$pnp = @(Get-CimInstance -Query "SELECT Name,PNPClass,PNPDeviceID,Present,ConfigManagerErrorCode FROM Win32_PnPEntity WHERE PNPClass='Display' OR PNPClass='ComputeAccelerator' OR Name LIKE '%NPU%' OR Name LIKE '%IPU%' OR Name LIKE '%AI Boost%' OR Name LIKE '%Hexagon%'")
$registry = @('CurrentControlSet', 'ControlSet001') | ForEach-Object {
    $classPath = "HKLM:\SYSTEM\$_\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*"
    Get-ItemProperty -Path $classPath | Where-Object { $_.DriverDesc }
}
$nv = @()
if (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue) {
    $nv = @(nvidia-smi.exe --query-gpu=name,memory.total,driver_version,compute_cap --format=csv,noheader,nounits 2>$null)
}
$virtualName = 'gameviewer|mumu|parsec|microsoft.*(?:basic|remote|indirect)|citrix|vmware|virtualbox|virtual.*(?:display|gpu|adapter)|oray|iddsample|spacedesk|displaylink|remote display|hyper-v|qxl|virtio'
function DeviceStatus($device) {
    if ($device.Present -eq $false -or $device.ConfigManagerErrorCode -in @(24, 45)) { return 'missing' }
    if ($device.ConfigManagerErrorCode -eq 0) { return 'ready' }
    return 'driver_issue'
}
$gpus = @(foreach ($item in ($pnp | Where-Object { $_.PNPClass -eq 'Display' -and $_.Name -notmatch $virtualName })) {
    if ($item.PNPDeviceID -notmatch '^PCI\\VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})(?:&SUBSYS_([0-9A-F]{8}))?') { continue }
    $maker = $Matches[1]
    $device = $Matches[2]
    $subsystem = $Matches[3]
    $vendor = switch ($maker) { '1002' {'amd'} '10DE' {'nvidia'} '8086' {'intel'} default {'other'} }
    $status = DeviceStatus $item
    $presentName = $item.Name
    if ($status -eq 'missing' -and ($pnp | Where-Object { $_.Name -eq $presentName -and (DeviceStatus $_) -ne 'missing' })) { continue }
    $current = $displayRows | Where-Object PNPDeviceID -eq $item.PNPDeviceID | Select-Object -First 1
    $driverKey = (Get-ItemProperty -LiteralPath ("HKLM:\SYSTEM\CurrentControlSet\Enum\" + $item.PNPDeviceID)).Driver
    $driver = if ($driverKey) { Get-ItemProperty -LiteralPath ("HKLM:\SYSTEM\CurrentControlSet\Control\Class\" + $driverKey) }
    if (!$driver) {
        $driver = $registry | Where-Object { $_.DriverDesc -eq $item.Name -and (!$current.DriverVersion -or $_.DriverVersion -eq $current.DriverVersion) } | Select-Object -First 1
    }
    $dx = $adapters | Where-Object { ('{0:X4}' -f $_.Vendor) -eq $maker -and ('{0:X4}' -f $_.Device) -eq $device -and (!$subsystem -or ('{0:X8}' -f $_.Subsystem) -eq $subsystem) } | Select-Object -First 1
    $dedicated = $driver.'HardwareInformation.qwMemorySize'
    if ($dedicated -is [byte[]] -and $dedicated.Length -eq 8) { $dedicated = [BitConverter]::ToUInt64($dedicated) }
    if (!$dedicated -and $dx) { $dedicated = $dx.Dedicated }
    $drv = if ($current.DriverVersion) { $current.DriverVersion } else { $driver.DriverVersion }
    $compute = $null
    $gpuRow = $nv | Where-Object { $_.Split(',')[0].Trim() -eq $item.Name -or $_.Split(',')[0].Trim().EndsWith($item.Name) } | Select-Object -First 1
    if ($gpuRow) {
        $gpuFields = $gpuRow.Split(',').Trim()
        if ($gpuFields[1] -match '^\d+$') { $dedicated = [uint64]$gpuFields[1] * 1MB }
        if ($gpuFields[3] -match '^\d+\.\d+$') { $compute = [double]::Parse($gpuFields[3], [Globalization.CultureInfo]::InvariantCulture) }
    }
    $discrete = $null
    if ($vendor -eq 'nvidia' -or $item.Name -match '\bRX\s*\d{4}|\bRadeon PRO W\d|\bArc [AB]\d{3}\b') { $discrete = $true }
    elseif ($vendor -eq 'intel' -or $item.Name -match 'Radeon(?:\s+\d{3}M|\(TM\) Graphics|\s+Graphics)') { $discrete = $false }
    $row = [ordered]@{
        name = $item.Name; vendor = $vendor; discrete = $discrete; status = $status; architecture = $null
        vramBytes = $(if ($dedicated -gt 0) { [uint64]$dedicated }); driverVersion = $drv; cudaCompute = $compute
    }
    if ($dx -and $status -eq 'ready') { $row.adapterIndex = $dx.Index; $row.dx12 = $dx.Dx12 }
    $row
})
foreach ($driver in ($registry | Where-Object { $_.MatchingDeviceId -match '^PCI\\VEN_8086' } | Sort-Object DriverDesc -Unique)) {
    if ($driver.DriverDesc -notin $gpus.name -and $driver.DriverDesc -notmatch $virtualName) {
        $gpus += @{ name = $driver.DriverDesc; vendor = 'intel'; discrete = $null; status = 'missing'
            vramBytes = $null; driverVersion = $driver.DriverVersion; architecture = $null; cudaCompute = $null }
    }
}
$npus = @(foreach ($item in $pnp) {
    $label = $item.Name
    if ($item.PNPClass -ne 'ComputeAccelerator' -and $label -notmatch 'AI Boost|\bNPU\b|\bIPU\b|Hexagon.*(?:AI|Tensor|NPU)') { continue }
    if ($item.PNPClass -eq 'Display' -or $label -match $virtualName) { continue }
    $vendor = if ($item.PNPDeviceID -match 'VEN_8086' -or $label -match 'Intel|AI Boost') { 'intel' }
      elseif ($item.PNPDeviceID -match 'VEN_1022' -or $label -match 'AMD|Ryzen') { 'amd' }
      elseif ($item.PNPDeviceID -match 'VEN_17CB' -or $label -match 'Qualcomm|Hexagon') { 'qualcomm' }
      else { 'other' }
    if ($label -and ($item.PNPClass -eq 'ComputeAccelerator' -or $vendor -ne 'other')) {
        @{ name = $label; vendor = $vendor; status = (DeviceStatus $item) }
    }
})
$cores = ($cpuList | Measure-Object -Property NumberOfCores -Sum).Sum
$threads = ($cpuList | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum
[ordered]@{
    platform = 'win32'
    arch = switch ([Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture.ToString()) { 'X64' { 'x64' } 'Arm64' { 'arm64' } default { 'ia32' } }
    cpu = @{
        name = if ($cpuList.Count) { $cpuList[0].Name.Trim() } else { 'CPU' }
        cores = $(if ($cores) { $cores }); threads = $(if ($threads) { $threads } else { [Environment]::ProcessorCount })
        avx2 = try { [ListeningHardware]::IsProcessorFeaturePresent(40) } catch { $null }
    }
    ram = @{ totalGiB = $os.TotalVisibleMemorySize / 1MB; freeGiB = $os.FreePhysicalMemory / 1MB }
    disk = @{ freeGiB = $disk }; gpus = @($gpus); npus = @($npus)
} | ConvertTo-Json -Depth 6 -Compress
