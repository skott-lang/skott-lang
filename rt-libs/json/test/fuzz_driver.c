/* E07-S02 libFuzzer harness for the C ABI boundary (backs the AC6
 * "boundary tested (... fuzz)" wording).
 *
 * COVERAGE HONESTY: the pinned Rattle backend compiles .rt MIR to
 * x86-64 machine code itself (no C/LLVM emission, no cc toolchain
 * step for library code), so the .so CANNOT be built with
 * SanitizerCoverage at this pin and libFuzzer receives NO coverage
 * feedback from the JSON code. This harness therefore fuzzes with
 * (a) a structure-aware custom mutator/crossover over JSON tokens
 * (string escapes, number forms, literals, nesting edits) and
 * (b) harness-synthesized feedback: __sanitizer_cov_trace_cmp4
 * calls keyed on the boundary OUTCOME (error code + offset bucket,
 * or value type + span buckets) and on the input's token-shape
 * class (kinds of the first 21 JSON tokens), so the corpus keeps
 * structurally diverse inputs reaching distinct parser outcomes.
 * The cov/ft figures libFuzzer
 * reports measure the harness + this synthetic feedback only
 * (never the .so's own edges).
 * The evidence label is `libfuzzer-structure-aware-uninstrumented`
 * everywhere; never "coverage-guided" for the .so itself.
 *
 * Build on the run host:
 *   clang -O1 -g -fsanitize=fuzzer,address -o fuzz_driver fuzz_driver.c -ldl -lm
 * Run: SKOTT_JSON_SO=<libskott_json.so> ./fuzz_driver <corpus_dir>
 *      [-max_total_time=600 ...]
 * Every input unit runs validate + parse (+ accessors + free on a
 * handle); validate/parse agreement or an out-of-bounds error
 * record aborts, which libFuzzer reports as a crash. Inputs over
 * 64 KiB are skipped here (the 1 MiB string is covered by the
 * boundary driver). ASan leak detection at exit covers handle
 * leaks on the fuzz path. */
#include <dlfcn.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct skott_json_error { uint32_t code; uint64_t offset; };
typedef uint32_t (*validate_fn)(const uint8_t *, uint64_t, struct skott_json_error *);
typedef void *(*parse_fn)(const uint8_t *, uint64_t, struct skott_json_error *);
typedef void (*free_fn)(void *);
typedef uint32_t (*type_fn)(const void *);
typedef uint32_t (*span_fn)(const void *, uint64_t *, uint64_t *);
typedef double (*f64_fn)(const void *);

/* libFuzzer runtime hook, called here with harness-synthesized
 * outcome features (see header comment). */
void __sanitizer_cov_trace_cmp4(uint32_t Arg1, uint32_t Arg2);

static validate_fn p_validate;
static parse_fn p_parse;
static free_fn p_free;
static type_fn p_type;
static span_fn p_strspan, p_numspan;
static f64_fn p_f64;

static void feedback(uint32_t a, uint32_t b) {
    __sanitizer_cov_trace_cmp4(a, b);
}

int LLVMFuzzerInitialize(int *argc, char ***argv) {
    (void)argc; (void)argv;
    const char *so = getenv("SKOTT_JSON_SO");
    if (!so) so = "./libskott_json.so";
    void *h = dlopen(so, RTLD_NOW);
    if (!h) { fprintf(stderr, "fuzz_driver: dlopen %s failed: %s\n", so, dlerror()); return 1; }
    p_validate = (validate_fn)dlsym(h, "skott_json_validate");
    p_parse = (parse_fn)dlsym(h, "skott_json_parse");
    p_free = (free_fn)dlsym(h, "skott_json_free_handle");
    p_type = (type_fn)dlsym(h, "skott_json_value_type");
    p_strspan = (span_fn)dlsym(h, "skott_json_string_span");
    p_numspan = (span_fn)dlsym(h, "skott_json_number_span");
    p_f64 = (f64_fn)dlsym(h, "skott_json_number_f64");
    if (!p_validate || !p_parse || !p_free || !p_type || !p_strspan || !p_numspan || !p_f64) {
        fprintf(stderr, "fuzz_driver: dlsym failed: %s\n", dlerror());
        return 1;
    }
    return 0;
}

/* Token-shape class of the input: kinds of the first 21 tokens
 * packed 3 bits each (values 0..5 per the TK_ enum in the mutator
 * section, redeclared here as literals to keep this self-contained). */
static uint32_t shape_hash(const uint8_t *d, size_t n) {
    uint64_t h = 0;
    int shift = 0;
    size_t i = 0;
    while (i < n && shift < 63) {
        uint8_t c = d[i];
        int kind;
        if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
            while (i < n && (d[i] == ' ' || d[i] == '\t' || d[i] == '\n' || d[i] == '\r')) i++;
            kind = 0;
        } else if (c == '"') {
            i++;
            while (i < n) {
                if (d[i] == '\\' && i + 1 < n) { i += 2; continue; }
                if (d[i] == '"') { i++; break; }
                i++;
            }
            kind = 1;
        } else if ((c >= '0' && c <= '9') || c == '-' || c == '+') {
            while (i < n && ((d[i] >= '0' && d[i] <= '9') || d[i] == '-' || d[i] == '+' ||
                             d[i] == '.' || d[i] == 'e' || d[i] == 'E')) i++;
            kind = 2;
        } else if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) {
            while (i < n && ((d[i] >= 'a' && d[i] <= 'z') || (d[i] >= 'A' && d[i] <= 'Z'))) i++;
            kind = 3;
        } else if (c == '{' || c == '}' || c == '[' || c == ']' || c == ',' || c == ':') {
            kind = 4; i++;
        } else {
            kind = 5; i++;
        }
        h |= (uint64_t)(kind + 1) << shift;
        shift += 3;
    }
    return (uint32_t)(h ^ (h >> 32));
}

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
    if (size > 65536) return 0;
    /* Synthetic feedback, part 1: token-shape class (see header). */
    feedback(0x5000, shape_hash(data, size));
    struct skott_json_error err = {0, 0};
    uint32_t rc = p_validate(data, size, &err);
    if (rc != 0 && (err.code < 1 || err.code > 8 || err.offset > size)) abort();
    void *doc = p_parse(data, size, &err);
    if ((rc == 0) != (doc != NULL)) abort();
    if (!doc) {
        if (err.code < 1 || err.code > 8 || err.offset > size) abort();
        /* Synthetic feedback: distinct (code, offset bucket) outcomes
         * are distinct features, so the corpus keeps inputs that
         * reach distinct first-error positions. */
        uint32_t off = err.offset > 0xFFFFF ? 0xFFFFF : (uint32_t)err.offset;
        feedback(0xE000 + err.code, off);
        return 0;
    }
    uint64_t s = 0, l = 0;
    uint32_t t = p_type(doc);
    if (t > 5) abort();
    uint32_t r1 = p_strspan(doc, &s, &l);
    if (r1 && s + l > size) abort();
    uint32_t slen = r1 ? (l > 4095 ? 4095 : (uint32_t)l) : 0;
    uint64_t s2 = 0, l2 = 0;
    uint32_t r2 = p_numspan(doc, &s2, &l2);
    if (r2 && s2 + l2 > size) abort();
    uint32_t nlen = r2 ? (l2 > 4095 ? 4095 : (uint32_t)l2) : 0;
    double fv = p_f64(doc);
    p_free(doc);
    feedback(0x0C00 + t, (slen << 12) | nlen);
    if (r2) { /* number outcome class: decimal exponent bucket */
        int e = 0;
        (void)frexp(fv, &e);
        feedback(0x0D00, (uint32_t)(e + 1000));
    }
    return 0;
}

/* ---------- structure-aware JSON token mutator ---------- */

enum { TK_WS, TK_STR, TK_NUM, TK_WORD, TK_PUNCT, TK_OTHER };
struct tok { size_t start, end; int kind; };
#define MAXTOKS 4096
static struct tok toks[MAXTOKS];

static uint64_t prng_state;
static uint64_t rnd(void) { /* splitmix64 */
    uint64_t z = (prng_state += 0x9E3779B97F4A7C15ULL);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    return z ^ (z >> 31);
}
static size_t rnd_below(size_t n) { return n ? (size_t)(rnd() % n) : 0; }

static int is_ws_b(uint8_t c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r'; }
static int is_dig(uint8_t c) { return c >= '0' && c <= '9'; }
static int is_alpha(uint8_t c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }

static size_t tokenize(const uint8_t *d, size_t n) {
    size_t i = 0, nt = 0;
    while (i < n && nt < MAXTOKS) {
        uint8_t c = d[i];
        struct tok *t = &toks[nt];
        t->start = i;
        if (is_ws_b(c)) {
            while (i < n && is_ws_b(d[i])) i++;
            t->kind = TK_WS;
        } else if (c == '"') {
            i++;
            while (i < n) {
                if (d[i] == '\\' && i + 1 < n) { i += 2; continue; }
                if (d[i] == '"') { i++; break; }
                i++;
            }
            t->kind = TK_STR;
        } else if (is_dig(c) || c == '-' || c == '+') {
            while (i < n && (is_dig(d[i]) || d[i] == '-' || d[i] == '+' || d[i] == '.' ||
                             d[i] == 'e' || d[i] == 'E')) i++;
            t->kind = TK_NUM;
        } else if (is_alpha(c)) {
            while (i < n && is_alpha(d[i])) i++;
            t->kind = TK_WORD;
        } else if (is_dig(c)) {
            t->kind = TK_NUM; i++;
        } else {
            t->kind = (c == '{' || c == '}' || c == '[' || c == ']' || c == ',' || c == ':')
                          ? TK_PUNCT : TK_OTHER;
            i++;
        }
        t->end = i;
        nt++;
    }
    return nt;
}

/* Rebuild Data from source ranges: pieces alternate src-buffer and
 * generated-buffer segments. Simpler: assemble into a temp and copy. */
struct seg { const uint8_t *p; size_t n; };

static size_t assemble(uint8_t *out, size_t max, const struct seg *segs, size_t nseg) {
    size_t o = 0;
    for (size_t k = 0; k < nseg && o < max; k++) {
        size_t take = segs[k].n < max - o ? segs[k].n : max - o;
        memcpy(out + o, segs[k].p, take);
        o += take;
    }
    return o;
}

static const char *const num_forms[] = {
    "0", "-0", "1", "-12.34", "1e10", "1E-7", "0.5e+2", "01", "1.", ".5",
    "+1", "1e", "--1", "1e999", "123456789012345678901234567890", "0e0",
    "-0.0e-0", "9e9", "1.e5", "00.5",
};
static const char *const word_forms[] = {
    "true", "false", "null", "True", "TRUE", "nul", "tru", "nulll",
    "fals", "nulll", "x", "nan", "Infinity",
};
static const char *const seeds[] = {
    "null", "true", "0", "\"\"", "[]", "{}", "[1,2,3]",
    "{\"a\":1}", "\"hello\"", "-12.5e3", "[true,null,\"x\"]",
};

static size_t gen_string(uint8_t *buf, size_t max) {
    static const char *const esc[] = {"\\\"", "\\\\", "\\/", "\\b", "\\f", "\\n", "\\r", "\\t", "\\u00e9", "\\uD83D", "\\x", "\\u00", "\\uZZZZ", "\\0"};
    size_t o = 0;
    buf[o++] = '"';
    size_t len = rnd_below(16);
    for (size_t i = 0; i < len && o + 2 < max; i++) {
        uint64_t r = rnd() % 10;
        if (r < 2) {
            const char *e = esc[rnd_below(sizeof esc / sizeof *esc)];
            size_t el = strlen(e);
            if (o + el >= max) break;
            memcpy(buf + o, e, el); o += el;
        } else if (r < 3) {
            buf[o++] = (uint8_t)(rnd() & 0xFF); /* raw byte incl. control/high */
        } else {
            static const char alpha[] = "abcXYZ 09\xC3\xA9\xE2\x82\xAC";
            buf[o++] = (uint8_t)alpha[rnd_below(sizeof alpha - 1)];
        }
    }
    if (rnd() % 8 != 0 && o < max) buf[o++] = '"'; /* sometimes unterminated */
    return o;
}

size_t LLVMFuzzerCustomMutator(uint8_t *Data, size_t Size, size_t MaxSize, unsigned int Seed) {
    prng_state = 0x1000 + Seed;
    uint8_t tmp[8192];
    size_t cap = MaxSize < sizeof tmp ? MaxSize : sizeof tmp;
    if (Size == 0) {
        const char *s = seeds[rnd_below(sizeof seeds / sizeof *seeds)];
        size_t n = strlen(s);
        if (n > cap) n = cap;
        memcpy(Data, s, n);
        return n;
    }
    if (Size > cap) Size = cap;
    memcpy(tmp, Data, Size);
    size_t nt = tokenize(tmp, Size);
    if (nt == 0) return Size;
    size_t ti = rnd_below(nt);
    uint64_t op = rnd() % 10;
    struct seg segs[8];
    size_t ns = 0;
    uint8_t gen[256];
    uint8_t scope_open = 0, scope_close = 0, scope_nb = 0; /* live until assemble() below */
    size_t genlen = 0;
    int have_gen = 0;
    if (op <= 2) { /* replace token ti with a generated token of a related/new kind */
        have_gen = 1;
        int kind = toks[ti].kind;
        if (kind == TK_STR || rnd() % 4 == 0) {
            genlen = gen_string(gen, sizeof gen);
        } else if (kind == TK_NUM) {
            const char *f = num_forms[rnd_below(sizeof num_forms / sizeof *num_forms)];
            genlen = strlen(f); memcpy(gen, f, genlen);
        } else if (kind == TK_WORD) {
            const char *f = word_forms[rnd_below(sizeof word_forms / sizeof *word_forms)];
            genlen = strlen(f); memcpy(gen, f, genlen);
        } else {
            static const char puncts[] = "{}[],:";
            gen[0] = (uint8_t)puncts[rnd_below(sizeof puncts - 1)];
            genlen = 1;
        }
        segs[ns++] = (struct seg){tmp, toks[ti].start};
        segs[ns++] = (struct seg){gen, genlen};
        segs[ns++] = (struct seg){tmp + toks[ti].end, Size - toks[ti].end};
    } else if (op == 3) { /* delete a token range */
        size_t tj = ti + 1 + rnd_below(3);
        if (tj > nt) tj = nt;
        segs[ns++] = (struct seg){tmp, toks[ti].start};
        segs[ns++] = (struct seg){tmp + toks[tj - 1].end, Size - toks[tj - 1].end};
    } else if (op == 4) { /* duplicate a token range after itself */
        size_t tj = ti + 1 + rnd_below(4);
        if (tj > nt) tj = nt;
        size_t e = toks[tj - 1].end;
        segs[ns++] = (struct seg){tmp, e};
        segs[ns++] = (struct seg){tmp + toks[ti].start, e - toks[ti].start};
        segs[ns++] = (struct seg){tmp + e, Size - e};
    } else if (op == 5) { /* wrap token in brackets */
        scope_open = rnd() % 2 ? '[' : '{';
        scope_close = scope_open == '[' ? ']' : '}';
        segs[ns++] = (struct seg){tmp, toks[ti].start};
        segs[ns++] = (struct seg){&scope_open, 1};
        segs[ns++] = (struct seg){tmp + toks[ti].start, toks[ti].end - toks[ti].start};
        segs[ns++] = (struct seg){&scope_close, 1};
        segs[ns++] = (struct seg){tmp + toks[ti].end, Size - toks[ti].end};
    } else if (op == 6) { /* insert a generated token before ti */
        have_gen = 1;
        genlen = gen_string(gen, sizeof gen);
        if (toks[ti].kind == TK_NUM || rnd() % 2) {
            const char *f = num_forms[rnd_below(sizeof num_forms / sizeof *num_forms)];
            genlen = strlen(f); memcpy(gen, f, genlen);
        }
        segs[ns++] = (struct seg){tmp, toks[ti].start};
        segs[ns++] = (struct seg){gen, genlen};
        segs[ns++] = (struct seg){tmp + toks[ti].start, Size - toks[ti].start};
    } else if (op == 7 && nt >= 2) { /* swap two distinct tokens */
        size_t tj = rnd_below(nt - 1);
        if (tj >= ti) tj++; /* tj != ti guaranteed, both in [0,nt) */
        size_t lo = ti < tj ? ti : tj, hi = ti < tj ? tj : ti;
        segs[ns++] = (struct seg){tmp, toks[lo].start};
        segs[ns++] = (struct seg){tmp + toks[hi].start, toks[hi].end - toks[hi].start};
        segs[ns++] = (struct seg){tmp + toks[lo].end, toks[hi].start - toks[lo].end};
        segs[ns++] = (struct seg){tmp + toks[lo].start, toks[lo].end - toks[lo].start};
        segs[ns++] = (struct seg){tmp + toks[hi].end, Size - toks[hi].end};
    } else { /* byte-level flip / insert / delete */
        size_t pos = rnd_below(Size);
        uint64_t bop = rnd() % 3;
        if (bop == 0) {
            tmp[pos] = (uint8_t)rnd();
            segs[ns++] = (struct seg){tmp, Size};
        } else if (bop == 1 && Size > 1) {
            segs[ns++] = (struct seg){tmp, pos};
            segs[ns++] = (struct seg){tmp + pos + 1, Size - pos - 1};
        } else {
            scope_nb = (uint8_t)rnd();
            segs[ns++] = (struct seg){tmp, pos};
            segs[ns++] = (struct seg){&scope_nb, 1};
            segs[ns++] = (struct seg){tmp + pos, Size - pos};
        }
        (void)have_gen;
    }
    return assemble(Data, MaxSize, segs, ns);
}

size_t LLVMFuzzerCustomCrossOver(const uint8_t *Data1, size_t Size1,
                                 const uint8_t *Data2, size_t Size2,
                                 uint8_t *Out, size_t MaxOutSize,
                                 unsigned int Seed) {
    if (Size1 == 0 || Size2 == 0 || MaxOutSize == 0) return 0;
    prng_state = 0xBEEF + Seed;
    size_t n1 = Size1 < 8192 ? Size1 : 8192;
    size_t n2 = Size2 < 8192 ? Size2 : 8192;
    uint8_t a[8192], b[8192];
    memcpy(a, Data1, n1);
    memcpy(b, Data2, n2);
    /* token boundaries in copy 1 */
    size_t nt1 = tokenize(a, n1);
    size_t cut1 = nt1 ? toks[rnd_below(nt1)].start : n1 / 2;
    /* token boundaries in copy 2 (tokenize overwrites toks; save cut2 range) */
    size_t nt2 = tokenize(b, n2);
    size_t s2 = nt2 ? rnd_below(nt2) : 0;
    size_t e2 = nt2 ? toks[s2 < nt2 ? s2 : nt2 - 1].start : 0;
    size_t e2e = nt2 ? toks[s2 < nt2 ? s2 : nt2 - 1].end : 0;
    (void)e2;
    struct seg segs[3] = {{a, cut1}, {b + e2, e2e - e2}, {a + cut1, n1 - cut1}};
    return assemble(Out, MaxOutSize, segs, 3);
}
