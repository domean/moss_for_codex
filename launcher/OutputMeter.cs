using System;
using System.Runtime.InteropServices;

// Reads only the output endpoint's peak level. No audio samples are captured.
internal sealed class OutputMeter : IDisposable
{
    IAudioMeterInformation meter;
    DateTime refreshAt;

    public float Read()
    {
        try {
            if (DateTime.UtcNow >= refreshAt) {
                Dispose();
                refreshAt = DateTime.UtcNow.AddSeconds(2);
                var devices = (IMMDeviceEnumerator)new MMDeviceEnumerator();
                IMMDevice device = null;
                try {
                    Marshal.ThrowExceptionForHR(devices.GetDefaultAudioEndpoint(0, 1, out device));
                    var iid = typeof(IAudioMeterInformation).GUID;
                    object result;
                    Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23, IntPtr.Zero, out result));
                    meter = (IAudioMeterInformation)result;
                } finally {
                    if (device != null) Marshal.ReleaseComObject(device);
                    Marshal.ReleaseComObject(devices);
                }
            }
            float peak;
            if (meter != null && meter.GetPeakValue(out peak) >= 0)
                return Math.Max(0, Math.Min(1, peak));
        } catch (COMException) { Dispose(); }
        return 0;
    }

    public void Dispose()
    {
        if (meter != null) Marshal.ReleaseComObject(meter);
        meter = null;
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int flow, uint state, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, uint context, IntPtr parameters,
            [MarshalAs(UnmanagedType.IUnknown)] out object result);
    }

    [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioMeterInformation
    {
        [PreserveSig] int GetPeakValue(out float peak);
    }
}
