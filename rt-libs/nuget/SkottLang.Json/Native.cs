using System.Runtime.InteropServices;

namespace SkottLang.Json;

/// <summary>Stable error codes from the JSON core (u32 values).</summary>
public static class SkottJsonErrorCodes
{
    public const uint Ok = 0;
    public const uint UnexpectedEnd = 1;
    public const uint BadToken = 2;
    public const uint BadString = 3;
    public const uint Depth = 4;
    public const uint BadEscape = 5;
    public const uint BadUtf8 = 6;
    public const uint BadNumber = 7;
    public const uint BadLiteral = 8;
}

/// <summary>Top-level value kinds reported by the native library.</summary>
public enum JsonValueKind : uint
{
    Null = 0,
    Bool = 1,
    Number = 2,
    String = 3,
    Array = 4,
    Object = 5,
    Invalid = 6,
}

/// <summary>
/// C layout mirror of the native error record `{code: u32, offset: u64}`:
/// code at offset 0, offset at offset 8, total size 16.
/// </summary>
[StructLayout(LayoutKind.Sequential)]
public struct SkottJsonError
{
    public uint Code;
    public ulong Offset;

    public SkottJsonError(uint code, ulong offset)
    {
        Code = code;
        Offset = offset;
    }

    public override string ToString() => $"{{code={Code}, offset={Offset}}}";
}

/// <summary>Thrown when the loaded native library reports an ABI
/// version other than <see cref="SkottJsonNative.SupportedAbiVersion"/>.</summary>
public sealed class JsonAbiVersionException : InvalidOperationException
{
    public JsonAbiVersionException(uint actual, uint expected)
        : base($"SkottLang.Json native ABI version mismatch: library reports {actual}, " +
               $"this wrapper requires {expected}. Replace libskott_json.so with the " +
               $"linux-x64 (glibc) build shipped in this package.")
    {
        Actual = actual;
        Expected = expected;
    }

    public uint Actual { get; }
    public uint Expected { get; }
}

/// <summary>
/// P/Invoke surface for libskott_json.so (linux-x64 glibc only).
/// The ABI version is asserted once, at first load: a mismatch
/// throws <see cref="JsonAbiVersionException"/> before any other
/// native call. Handles must be freed through the library's own
/// <c>skott_json_free_handle</c>; <see cref="JsonDocument"/> does
/// that via a <see cref="SafeHandle"/>.
/// </summary>
public static class SkottJsonNative
{
    /// <summary>ABI version this wrapper was built against.</summary>
    public const uint SupportedAbiVersion = 1;

    private const string LibraryName = "skott_json";

    static SkottJsonNative()
    {
        NativeLibrary.SetDllImportResolver(
            typeof(SkottJsonNative).Assembly, ResolveLibrary);
        CheckAbiVersion(AbiVersion());
    }

    private static IntPtr ResolveLibrary(string libraryName, System.Reflection.Assembly assembly, DllImportSearchPath? searchPath)
    {
        if (libraryName != LibraryName)
        {
            return IntPtr.Zero;
        }

        // Explicit override first (tests point this at the built .so).
        // Fail closed when it is set: load exactly that path or
        // throw -- never silently fall through to another copy.
        string? overridePath = Environment.GetEnvironmentVariable("SKOTT_JSON_SO");
        if (overridePath is not null && overridePath.Length == 0)
        {
            throw new InvalidOperationException(
                "SKOTT_JSON_SO is set but empty; refusing to fall back to another " +
                "libskott_json.so. Unset SKOTT_JSON_SO or set it to an explicit path.");
        }
        if (!string.IsNullOrEmpty(overridePath))
        {
            if (!File.Exists(overridePath))
            {
                throw new FileNotFoundException(
                    $"SKOTT_JSON_SO is set to '{overridePath}' but no such file exists; " +
                    "refusing to fall back to another libskott_json.so.",
                    overridePath);
            }
            return NativeLibrary.Load(overridePath);
        }

        // NuGet RID asset layout next to the consuming assembly,
        // then next to the wrapper assembly, then the bare soname.
        foreach (string baseDir in new[] { AppContext.BaseDirectory, AppDomain.CurrentDomain.BaseDirectory })
        {
            if (string.IsNullOrEmpty(baseDir))
            {
                continue;
            }
            string candidate = Path.Combine(baseDir, "runtimes", "linux-x64", "native", "libskott_json.so");
            if (File.Exists(candidate))
            {
                return NativeLibrary.Load(candidate);
            }
        }
        return NativeLibrary.Load("libskott_json.so", assembly, searchPath);
    }

    /// <summary>Fail the load unless <paramref name="actual"/> is
    /// the ABI version this wrapper supports. Exposed so the
    /// version-mismatch path is directly testable.</summary>
    public static void CheckAbiVersion(uint actual)
    {
        if (actual != SupportedAbiVersion)
        {
            throw new JsonAbiVersionException(actual, SupportedAbiVersion);
        }
    }

    /// <summary>Force the load-time ABI assertion to run now.</summary>
    public static void EnsureLoaded() => _ = SupportedAbiVersion;

    [DllImport(LibraryName, EntryPoint = "skott_json_abi_version", CallingConvention = CallingConvention.Cdecl)]
    public static extern uint AbiVersion();

    [DllImport(LibraryName, EntryPoint = "skott_json_validate", CallingConvention = CallingConvention.Cdecl)]
    internal static unsafe extern uint ValidatePtr(byte* ptr, ulong len, out SkottJsonError error);

    [DllImport(LibraryName, EntryPoint = "skott_json_parse", CallingConvention = CallingConvention.Cdecl)]
    internal static unsafe extern IntPtr ParsePtr(byte* ptr, ulong len, out SkottJsonError error);

    [DllImport(LibraryName, EntryPoint = "skott_json_free_handle", CallingConvention = CallingConvention.Cdecl)]
    internal static extern void FreeHandle(IntPtr handle);

    [DllImport(LibraryName, EntryPoint = "skott_json_value_type", CallingConvention = CallingConvention.Cdecl)]
    public static extern uint ValueType(IntPtr handle);

    [DllImport(LibraryName, EntryPoint = "skott_json_string_span", CallingConvention = CallingConvention.Cdecl)]
    public static extern uint StringSpan(IntPtr handle, out ulong start, out ulong len);

    [DllImport(LibraryName, EntryPoint = "skott_json_number_span", CallingConvention = CallingConvention.Cdecl)]
    public static extern uint NumberSpan(IntPtr handle, out ulong start, out ulong len);

    [DllImport(LibraryName, EntryPoint = "skott_json_number_f64", CallingConvention = CallingConvention.Cdecl)]
    public static extern double NumberF64(IntPtr handle);

    [DllImport(LibraryName, EntryPoint = "skott_json_array_len", CallingConvention = CallingConvention.Cdecl)]
    public static extern ulong ArrayLen(IntPtr handle);

    [DllImport(LibraryName, EntryPoint = "skott_json_array_item", CallingConvention = CallingConvention.Cdecl)]
    public static extern uint ArrayItem(IntPtr handle, ulong index, out ulong start, out ulong len);

    [DllImport(LibraryName, EntryPoint = "skott_json_object_get", CallingConvention = CallingConvention.Cdecl)]
    internal static unsafe extern uint ObjectGetPtr(IntPtr handle, byte* key, ulong keyLen, out ulong start, out ulong len);
}

/// <summary>Thrown by Parse on invalid input; carries the stable
/// native code and byte offset.</summary>
public sealed class JsonParseException : Exception
{
    public JsonParseException(uint code, ulong offset)
        : base($"invalid JSON: error code {code} at byte offset {offset}")
    {
        Code = code;
        Offset = offset;
    }

    public uint Code { get; }
    public ulong Offset { get; }
}

/// <summary>
/// SafeHandle over a native parse handle. Release goes through
/// the library's own free function exactly once (SafeHandle
/// guarantees single release), and a live-handle counter tracks
/// alloc/free balance for leak checks.
/// </summary>
public sealed class JsonDocumentHandle : SafeHandle
{
    private static long _liveCount;
    private static long _freedCount;

    internal JsonDocumentHandle(IntPtr handle)
        : base(IntPtr.Zero, ownsHandle: true)
    {
        SetHandle(handle);
        Interlocked.Increment(ref _liveCount);
    }

    public static long LiveCount => Interlocked.Read(ref _liveCount);
    public static long FreedCount => Interlocked.Read(ref _freedCount);

    public override bool IsInvalid => handle == IntPtr.Zero;

    protected override bool ReleaseHandle()
    {
        SkottJsonNative.FreeHandle(handle);
        Interlocked.Decrement(ref _liveCount);
        Interlocked.Increment(ref _freedCount);
        return true;
    }
}

/// <summary>A byte span (start, length) into the input given to Parse.</summary>
public readonly struct JsonSpan
{
    public JsonSpan(ulong start, ulong length)
    {
        Start = start;
        Length = length;
    }

    public ulong Start { get; }
    public ulong Length { get; }
}

/// <summary>
/// A parsed JSON document. Owns a copy of the input bytes (spans
/// returned by accessors index into it) and the native handle.
/// Disposing frees the native handle exactly once through the
/// library's own <c>skott_json_free_handle</c>.
/// </summary>
public sealed class JsonDocument : IDisposable
{
    private readonly byte[] _bytes;
    private readonly JsonDocumentHandle _handle;
    private bool _disposed;

    internal JsonDocument(byte[] bytes, JsonDocumentHandle handle)
    {
        _bytes = bytes;
        _handle = handle;
    }

    private readonly object _gate = new();

    // Every native call runs under _gate, and Dispose takes the
    // same lock before freeing, so a concurrent Dispose cannot
    // free the handle mid-call. Native calls never re-enter this
    // document, so the lock cannot deadlock.
    private T WithHandle<T>(Func<IntPtr, T> call)
    {
        lock (_gate)
        {
            ThrowIfDisposed();
            return call(_handle.DangerousGetHandle());
        }
    }

    public JsonValueKind ValueType =>
        (JsonValueKind)WithHandle(h => SkottJsonNative.ValueType(h));

    public ulong ArrayLength => WithHandle(h => SkottJsonNative.ArrayLen(h));

    public double NumberF64 => WithHandle(h => SkottJsonNative.NumberF64(h));

    public bool TryStringSpan(out JsonSpan span)
    {
        ulong start = 0, len = 0;
        uint ok = WithHandle(h => SkottJsonNative.StringSpan(h, out start, out len));
        span = new JsonSpan(start, len);
        return ok == 1;
    }

    public bool TryNumberSpan(out JsonSpan span)
    {
        ulong start = 0, len = 0;
        uint ok = WithHandle(h => SkottJsonNative.NumberSpan(h, out start, out len));
        span = new JsonSpan(start, len);
        return ok == 1;
    }

    public bool TryArrayItem(ulong index, out JsonSpan span)
    {
        ulong start = 0, len = 0;
        uint ok = WithHandle(h => SkottJsonNative.ArrayItem(h, index, out start, out len));
        span = new JsonSpan(start, len);
        return ok == 1;
    }

    public bool TryObjectGet(ReadOnlySpan<byte> key, out JsonSpan span)
    {
        byte[] keyCopy = key.ToArray();
        ulong start = 0, len = 0;
        uint ok = WithHandle(h =>
        {
            unsafe
            {
                fixed (byte* keyPtr = keyCopy)
                {
                    return SkottJsonNative.ObjectGetPtr(h, keyPtr, (ulong)keyCopy.Length, out start, out len);
                }
            }
        });
        span = new JsonSpan(start, len);
        return ok == 1;
    }

    /// <summary>The bytes of a span previously returned by an accessor.</summary>
    public ReadOnlySpan<byte> BytesOf(JsonSpan span)
    {
        ThrowIfDisposed();
        if (span.Start > (ulong)_bytes.Length || span.Length > (ulong)_bytes.Length - span.Start)
        {
            throw new InvalidOperationException(
                $"span {span.Start}:{span.Length} is outside the document bytes ({_bytes.Length})");
        }
        return new ReadOnlySpan<byte>(_bytes, (int)span.Start, (int)span.Length);
    }

    /// <summary>The document bytes (the copy given to Parse).</summary>
    public ReadOnlySpan<byte> Bytes
    {
        get
        {
            ThrowIfDisposed();
            return _bytes;
        }
    }

    private void ThrowIfDisposed()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
    }

    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            _handle.Dispose();
        }
        GC.SuppressFinalize(this);
    }
}

/// <summary>Span-based entry points over the C ABI.</summary>
public static class SkottJson
{
    static SkottJson() => SkottJsonNative.EnsureLoaded();

    /// <summary>Validate raw bytes. Returns null when valid, else
    /// the first error as a <see cref="SkottJsonError"/> struct.</summary>
    public static SkottJsonError? Validate(ReadOnlySpan<byte> bytes)
    {
        unsafe
        {
            fixed (byte* ptr = bytes)
            {
                uint rc = SkottJsonNative.ValidatePtr(ptr, (ulong)bytes.Length, out SkottJsonError error);
                return rc == SkottJsonErrorCodes.Ok ? null : error;
            }
        }
    }

    /// <summary>Parse raw bytes into an owned document, or throw
    /// <see cref="JsonParseException"/> with the stable code/offset.
    /// Accepts exactly the inputs <see cref="Validate"/> accepts.</summary>
    public static JsonDocument Parse(ReadOnlySpan<byte> bytes)
    {
        byte[] copy = bytes.ToArray();
        unsafe
        {
            fixed (byte* ptr = copy)
            {
                IntPtr raw = SkottJsonNative.ParsePtr(ptr, (ulong)copy.Length, out SkottJsonError error);
                if (raw == IntPtr.Zero)
                {
                    throw new JsonParseException(error.Code, error.Offset);
                }
                return new JsonDocument(copy, new JsonDocumentHandle(raw));
            }
        }
    }

    /// <summary>Live native handles (leak check for tests/hosts).</summary>
    public static long LiveHandles => JsonDocumentHandle.LiveCount;

    /// <summary>Handles freed through the library so far.</summary>
    public static long FreedHandles => JsonDocumentHandle.FreedCount;
}
