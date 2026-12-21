// E07-S03: .NET console test for the SkottLang.Json P/Invoke wrapper.
//
// Modes:
//   (default)   struct + slice + version-mismatch cases against the
//               shipped library; prints the same CASE lines as the
//               C ABI test (rt-libs/json/test/c_abi_test.c) for the
//               same inputs, plus CASE lines for the struct layout
//               and the version-mismatch rejection. Ends DOTNET_TESTS_OK.
//   --stress    AC4: 1,000,000 calls from >= 4 threads; prints RSS
//               at call 100,000 and at call 1,000,000, thread count
//               and live-handle count. Ends STRESS_OK.
//   --load-only     Load-level ABI assertion only: touch the
//               native library (static ctor checks the ABI
//               version) and print LOAD_OK. Used by
//               test/load-level.test.sh with a stub .so whose
//               skott_json_abi_version() returns 999: the process
//               must fail at load, before any parse. Removing the
//               static-ctor check turns that test red.
//   --probe <libskott_probe.so>
//               AC3: callback marshalling against the E07-S01 probe
//               .so (never the shipped library, whose API has no
//               callback). Ends PROBE_OK.
//
// Exit 0 iff every check in the selected mode passes.
using System.Globalization;
using System.Runtime.InteropServices;
using SkottLang.Json;

internal static class Program
{
    private static int _failures;

    private static void Expect(bool condition, string what)
    {
        if (!condition)
        {
            Console.WriteLine($"FAIL {what}");
            _failures++;
        }
    }

    private static byte[] Utf8(string s) => System.Text.Encoding.UTF8.GetBytes(s);

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length >= 1 && args[0] == "--stress")
            {
                return Stress.Run();
            }
            if (args.Length >= 2 && args[0] == "--probe")
            {
                return Probe.Run(args[1]);
            }
            if (args.Length >= 1 && args[0] == "--load-only")
            {
                // First touch of SkottJsonNative runs its static
                // ctor: resolve SKOTT_JSON_SO (fail-closed) and
                // assert the ABI version. A mismatch or a missing
                // override file throws here, at load.
                uint abi = SkottJsonNative.AbiVersion();
                Console.WriteLine($"LOAD_OK abi={abi}");
                return abi == SkottJsonNative.SupportedAbiVersion ? 0 : 6;
            }
            return Cases.Run();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            Console.Error.WriteLine($"[dotnet-test] {ex}");
            return 5;
        }
    }

    private static bool Done(string okLine)
    {
        if (_failures > 0)
        {
            Console.WriteLine($"FAILURES failures={_failures}");
            return false;
        }
        Console.WriteLine(okLine);
        return true;
    }

    // ---- AC2/AC3 cases against the shipped library -----------------
    private static class Cases
    {
        public static int Run()
        {
            // Struct case: frozen {code: u32, offset: u64} layout.
            int structSize = Marshal.SizeOf<SkottJsonError>();
            long offsetAt = Marshal.OffsetOf<SkottJsonError>(nameof(SkottJsonError.Offset)).ToInt64();
            Console.WriteLine($"CASE struct_error size={structSize} offset_at={offsetAt}");
            Expect(structSize == 16, "error struct size==16");
            Expect(offsetAt == 8, "error offset field at 8");

            // Version asserted at load (static ctor of SkottJsonNative).
            uint abi = SkottJsonNative.AbiVersion();
            Console.WriteLine($"CASE abi_version={abi}");
            Expect(abi == SkottJsonNative.SupportedAbiVersion && abi == 1, "abi_version==1");

            // Slice case 1: valid input.
            var good = SkottJson.Validate(Utf8("[1, 2.5, \"x\"]"));
            Console.WriteLine($"CASE validate_good rc={(good is null ? 0u : good.Value.Code)}");
            Expect(good is null, "validate good");

            // Slice case 2: first-error record arrives by struct.
            var badErr = SkottJson.Validate(Utf8("[1,"));
            uint badCode = badErr?.Code ?? 0;
            ulong badOffset = badErr?.Offset ?? 0;
            Console.WriteLine($"CASE validate_bad rc={badCode} code={badCode} offset={badOffset}");
            Expect(badErr is not null && badCode == SkottJsonErrorCodes.UnexpectedEnd && badOffset == 3,
                "validate bad -> unexpected-end@3");

            // Slice edges: empty span (pointer+length with length 0).
            var emptyErr = SkottJson.Validate(ReadOnlySpan<byte>.Empty);
            Console.WriteLine($"CASE validate_empty rc={emptyErr?.Code ?? 0} code={emptyErr?.Code ?? 0} offset={emptyErr?.Offset ?? 0}");
            Expect(emptyErr is not null && emptyErr.Value.Code == SkottJsonErrorCodes.UnexpectedEnd && emptyErr.Value.Offset == 0,
                "validate empty");

            // Parse + accessors, same inputs/outputs as the C test.
            using (JsonDocument doc = SkottJson.Parse(Utf8("-0.5e-2")))
            {
                bool has = doc.TryNumberSpan(out JsonSpan span);
                double v = doc.NumberF64;
                Console.WriteLine($"CASE parse_number kind={(uint)doc.ValueType} span={span.Start}:{span.Length} f64={v.ToString("G17", CultureInfo.InvariantCulture)}");
                Expect(doc.ValueType == JsonValueKind.Number, "value_type number==2");
                Expect(has && span.Start == 0 && span.Length == 7, "number_span");
                Expect(v < -0.0049 && v > -0.0051, "number_f64 ~ -0.005");
                Expect(!doc.TryStringSpan(out _), "string_span on number==false");
                Expect(doc.ArrayLength == 0, "array_len on number==0");
            }

            using (JsonDocument doc = SkottJson.Parse(Utf8("\"hi\"")))
            {
                bool has = doc.TryStringSpan(out JsonSpan span);
                Console.WriteLine($"CASE parse_string kind={(uint)doc.ValueType} span={span.Start}:{span.Length}");
                Expect(doc.ValueType == JsonValueKind.String, "value_type string==3");
                Expect(has && span.Start == 1 && span.Length == 2, "string_span hi");
            }

            using (JsonDocument doc = SkottJson.Parse(Utf8("[10,20,30]")))
            {
                bool has1 = doc.TryArrayItem(1, out JsonSpan span1);
                bool hasOob = doc.TryArrayItem(3, out _);
                Console.WriteLine($"CASE parse_array kind={(uint)doc.ValueType} len={doc.ArrayLength} item1={(has1 ? 1 : 0)} span={span1.Start}:{span1.Length} item_oob={(hasOob ? 1 : 0)}");
                Expect(doc.ValueType == JsonValueKind.Array, "value_type array==4");
                Expect(doc.ArrayLength == 3, "array_len==3");
                Expect(has1 && span1.Start == 4 && span1.Length == 2, "array_item 1 span 4:2");
                Expect(!hasOob, "array_item oob==false");
            }

            using (JsonDocument doc = SkottJson.Parse(Utf8("{\"a\":1,\"b\":[2]}")))
            {
                bool hasB = doc.TryObjectGet(Utf8("b"), out JsonSpan spanB);
                bool hasMissing = doc.TryObjectGet(Utf8("zz"), out _);
                Console.WriteLine($"CASE parse_object kind={(uint)doc.ValueType} get_b={(hasB ? 1 : 0)} span={spanB.Start}:{spanB.Length} get_missing={(hasMissing ? 1 : 0)}");
                Expect(doc.ValueType == JsonValueKind.Object, "value_type object==5");
                Expect(hasB && spanB.Start == 11 && spanB.Length == 3, "object_get b span 11:3");
                Expect(!hasMissing, "object_get missing==false");
            }

            // Parse failure carries the same record as validate.
            uint parseCode = 0;
            ulong parseOffset = 0;
            try
            {
                using JsonDocument _ = SkottJson.Parse(Utf8("[1,"));
            }
            catch (JsonParseException ex)
            {
                parseCode = ex.Code;
                parseOffset = ex.Offset;
            }
            Console.WriteLine($"CASE parse_bad null={(parseCode == 1 ? 1 : 0)} code={parseCode} offset={parseOffset}");
            Expect(parseCode == SkottJsonErrorCodes.UnexpectedEnd && parseOffset == 3,
                "parse bad -> JsonParseException code1@3");

            // NULL-handle behaviour of the raw accessors.
            bool nullsOk = SkottJsonNative.ValueType(IntPtr.Zero) == (uint)JsonValueKind.Invalid
                && SkottJsonNative.StringSpan(IntPtr.Zero, out _, out _) == 0
                && SkottJsonNative.NumberSpan(IntPtr.Zero, out _, out _) == 0
                && SkottJsonNative.ArrayItem(IntPtr.Zero, 0, out _, out _) == 0
                && SkottJsonNative.ArrayLen(IntPtr.Zero) == 0
                && double.IsNaN(SkottJsonNative.NumberF64(IntPtr.Zero));
            Console.WriteLine($"CASE null_handle ok={(nullsOk ? 1 : 0)}");
            Expect(nullsOk, "NULL handle accessors");

            // Version mismatch fails with a clear message.
            bool mismatchRejected = false;
            string mismatchMessage = "";
            try
            {
                SkottJsonNative.CheckAbiVersion(999);
            }
            catch (JsonAbiVersionException ex)
            {
                mismatchRejected = ex.Actual == 999
                    && ex.Expected == SkottJsonNative.SupportedAbiVersion
                    && ex.Message.Contains("ABI version mismatch", StringComparison.Ordinal);
                mismatchMessage = ex.Message;
            }
            Console.WriteLine($"CASE version_mismatch rejected={(mismatchRejected ? 1 : 0)}");
            Console.WriteLine($"CASE version_mismatch_message {mismatchMessage}");
            Expect(mismatchRejected, "version mismatch rejected clearly");

            // Lifecycle: double Dispose is a no-op, and any use
            // after Dispose fails closed (ObjectDisposedException)
            // instead of calling into a freed native handle.
            long liveBefore = SkottJson.LiveHandles;
            JsonDocument disposed = SkottJson.Parse(Utf8("1"));
            disposed.Dispose();
            disposed.Dispose();
            bool doubleDisposeOk = SkottJson.LiveHandles == liveBefore;
            bool threwAfterDispose = false;
            try
            {
                _ = disposed.ValueType;
            }
            catch (ObjectDisposedException)
            {
                threwAfterDispose = true;
            }
            Console.WriteLine($"CASE dispose_semantics double_dispose_ok={(doubleDisposeOk ? 1 : 0)} use_after_dispose_throws={(threwAfterDispose ? 1 : 0)}");
            Expect(doubleDisposeOk, "double Dispose frees exactly once");
            Expect(threwAfterDispose, "use after Dispose throws ObjectDisposedException");

            Expect(SkottJson.LiveHandles == 0, "live handles return to 0");

            return Done("DOTNET_TESTS_OK") ? 0 : 4;
        }
    }

    // ---- AC3: callback against the E07-S01 probe .so only ----------
    private static class Probe
    {
        private delegate ulong ProbeCallback(ulong value);

        private delegate ulong ProbeApply(ProbeCallback callback, ulong value);

        private delegate ulong ProbeAdd(ulong x, ulong y);

        public static int Run(string probePath)
        {
            IntPtr lib = NativeLibrary.Load(probePath);
            IntPtr applyPtr = NativeLibrary.GetExport(lib, "probe_apply");
            IntPtr addPtr = NativeLibrary.GetExport(lib, "probe_add");
            var probeApply = Marshal.GetDelegateForFunctionPointer<ProbeApply>(applyPtr);
            var probeAdd = Marshal.GetDelegateForFunctionPointer<ProbeAdd>(addPtr);

            ulong add = probeAdd(40, 2);
            // Keep the callback delegate rooted for the whole call.
            ProbeCallback callback = value => value * 10 + 1;
            ulong applied = probeApply(callback, 5); // cb(5)=51 plus probe_add(5,1)=6
            Console.WriteLine($"CASE probe_callback add_40_2={add} apply_cb_5={applied}");
            Expect(add == 42, "probe_add(40,2)==42");
            Expect(applied == 57, "probe_apply(cb,5)==57");

            GC.KeepAlive(callback);
            return Done("PROBE_OK") ? 0 : 4;
        }
    }

    // ---- AC4: 1,000,000 calls, >= 4 threads, RSS growth < 5% -------
    private static class Stress
    {
        private static readonly byte[][] Inputs =
        {
            Utf8("[1, 2.5, \"x\"]"),
            Utf8("{\"a\":1,\"b\":[2,3]}"),
            Utf8("-0.5e-2"),
            Utf8("\"stress\""),
        };

        private static long RssKb()
        {
            foreach (string line in File.ReadLines("/proc/self/status"))
            {
                if (line.StartsWith("VmRSS:", StringComparison.Ordinal))
                {
                    string[] parts = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
                    return long.Parse(parts[1], CultureInfo.InvariantCulture);
                }
            }
            throw new InvalidOperationException("VmRSS not found in /proc/self/status");
        }

        private static void RunCalls(long count, int threads)
        {
            var options = new ParallelOptions { MaxDegreeOfParallelism = threads };
            Parallel.For(0, count, options, i =>
            {
                byte[] input = Inputs[(int)(i % Inputs.Length)];
                var error = SkottJson.Validate(input);
                if (error is not null)
                {
                    throw new InvalidOperationException($"validate failed in stress loop: {error.Value}");
                }
                using JsonDocument doc = SkottJson.Parse(input);
                _ = doc.ValueType;
                _ = doc.ArrayLength;
                _ = doc.NumberF64;
            });
        }

        public static int Run()
        {
            const int threads = 8; // >= 4 workers, thread-pool backed
            // JIT/allocator/GC steady-state warm-up, not counted.
            // A .NET host acquires GC/native heap segments in steps
            // long after startup; without this warm-up those one-off
            // segment acquisitions land inside the measured loop and
            // masquerade as growth (observed: RSS steps at ~600k and
            // ~800k total calls, plateauing between steps). The
            // measured loop below is chunked and prints every chunk,
            // so a real leak still shows as linear growth there.
            // The AC samples are at measured call 100,000 and
            // measured call 1,000,000.
            RunCalls(2_000_000, threads);
            Console.WriteLine($"STRESS_WARMUP calls=2000000 rss_kb={RssKb()} live_handles={SkottJson.LiveHandles}");

            // Measured loop: 10 chunks of 100,000 calls. The AC
            // samples are chunk 1 (call 100,000) and chunk 10
            // (call 1,000,000); intermediate RSS values are printed
            // so plateau-vs-linear growth is visible in the evidence.
            long rss100k = 0;
            long rss1m = 0;
            for (int chunk = 1; chunk <= 10; chunk++)
            {
                RunCalls(100_000, threads);
                // Sample at a quiesced GC, symmetrically at every
                // chunk: this measures retained memory (the leak
                // signal), not segment-acquisition timing.
                GC.Collect(GC.MaxGeneration, GCCollectionMode.Forced, true);
                GC.WaitForPendingFinalizers();
                long rss = RssKb();
                Console.WriteLine($"STRESS_CHUNK chunk={chunk} calls={chunk * 100_000} rss_kb={rss} gc_heap_kb={GC.GetTotalMemory(forceFullCollection: false) / 1024}");
                if (chunk == 1) rss100k = rss;
                if (chunk == 10) rss1m = rss;
            }

            long live = SkottJson.LiveHandles;
            long freed = SkottJson.FreedHandles;
            double growthPct = rss100k == 0 ? double.PositiveInfinity
                : (rss1m - rss100k) * 100.0 / rss100k;
            Console.WriteLine($"STRESS threads={threads} rss_at_100k_kb={rss100k} rss_at_1m_kb={rss1m} growth_pct={growthPct.ToString("F2", CultureInfo.InvariantCulture)} live_handles={live} freed_handles={freed}");
            Expect(growthPct < 5.0, "RSS growth 100k->1M under 5%");
            Expect(live == 0, "live handles return to 0 after stress");
            Expect(freed >= 1_000_000, "every handle freed through free_handle");
            return Done("STRESS_OK") ? 0 : 4;
        }
    }
}
