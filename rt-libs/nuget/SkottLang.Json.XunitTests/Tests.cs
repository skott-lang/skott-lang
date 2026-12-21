// E07-S03 AC2/AC3: xUnit facts for the SkottLang.Json wrapper.
// The 3 shipped-library cases are StructCase, SliceCase and
// VersionMismatchCase; CallbackCase runs against the E07-S01 probe
// .so only (env SKOTT_PROBE_SO), never the shipped library.
using System.Runtime.InteropServices;
using SkottLang.Json;
using Xunit;

namespace SkottLang.Json.XunitTests;

public sealed class NativeCases
{
    private static byte[] Utf8(string s) => System.Text.Encoding.UTF8.GetBytes(s);

    [Fact]
    public void StructCase()
    {
        Assert.Equal(16, Marshal.SizeOf<SkottJsonError>());
        Assert.Equal(8, Marshal.OffsetOf<SkottJsonError>(nameof(SkottJsonError.Offset)).ToInt64());
        var error = new SkottJsonError(1, 3);
        Assert.Equal(1u, error.Code);
        Assert.Equal(3ul, error.Offset);
    }

    [Fact]
    public void SliceCase()
    {
        Assert.Equal(1u, SkottJsonNative.AbiVersion());
        Assert.Null(SkottJson.Validate(Utf8("[1, 2.5, \"x\"]")));

        SkottJsonError? bad = SkottJson.Validate(Utf8("[1,"));
        Assert.NotNull(bad);
        Assert.Equal(SkottJsonErrorCodes.UnexpectedEnd, bad!.Value.Code);
        Assert.Equal(3ul, bad.Value.Offset);

        Assert.Equal(SkottJsonErrorCodes.UnexpectedEnd,
            SkottJson.Validate(ReadOnlySpan<byte>.Empty)!.Value.Code);

        using JsonDocument doc = SkottJson.Parse(Utf8("[10,20,30]"));
        Assert.Equal(JsonValueKind.Array, doc.ValueType);
        Assert.Equal(3ul, doc.ArrayLength);
        Assert.True(doc.TryArrayItem(1, out JsonSpan span));
        Assert.Equal(4ul, span.Start);
        Assert.Equal(2ul, span.Length);
        Assert.Equal("20", System.Text.Encoding.UTF8.GetString(doc.BytesOf(span)));
    }

    [Fact]
    public void VersionMismatchCase()
    {
        var ex = Assert.Throws<JsonAbiVersionException>(
            () => SkottJsonNative.CheckAbiVersion(999));
        Assert.Equal(999u, ex.Actual);
        Assert.Equal(SkottJsonNative.SupportedAbiVersion, ex.Expected);
        Assert.Contains("ABI version mismatch", ex.Message, StringComparison.Ordinal);
        SkottJsonNative.CheckAbiVersion(SkottJsonNative.SupportedAbiVersion);
    }

    private delegate ulong ProbeCallback(ulong value);

    private delegate ulong ProbeApply(ProbeCallback callback, ulong value);

    [Fact]
    public void CallbackCase()
    {
        string? probePath = Environment.GetEnvironmentVariable("SKOTT_PROBE_SO");
        Assert.False(string.IsNullOrEmpty(probePath),
            "SKOTT_PROBE_SO must point at the E07-S01 probe .so (callback case only)");
        IntPtr lib = NativeLibrary.Load(probePath!);
        var probeApply = Marshal.GetDelegateForFunctionPointer<ProbeApply>(
            NativeLibrary.GetExport(lib, "probe_apply"));
        ProbeCallback callback = value => value * 10 + 1;
        Assert.Equal(57ul, probeApply(callback, 5));
        GC.KeepAlive(callback);
    }
}
