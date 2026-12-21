/* E07-S02 libFuzzer harness for the C ABI boundary (backs the AC6
 * "boundary tested (... fuzz)" wording). Build on the run host:
 *   clang -O1 -g -fsanitize=fuzzer,address -o fuzz_driver fuzz_driver.c -ldl -lm
 * Run: SKOTT_JSON_SO=<libskott_json.so> ./fuzz_driver <corpus_dir>
 *      [-max_total_time=600 -stats_file=fuzz.stats ...]
 * Every input unit runs validate + parse (+ accessors + free on a
 * handle); validate/parse agreement or an out-of-bounds error record
 * aborts, which libFuzzer reports as a crash. Inputs over 64 KiB are
 * skipped here (the 1 MiB string is covered by the boundary driver).
 * ASan leak detection at exit covers handle leaks on the fuzz path. */
#include <dlfcn.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

struct skott_json_error { uint32_t code; uint64_t offset; };
typedef uint32_t (*validate_fn)(const uint8_t *, uint64_t, struct skott_json_error *);
typedef void *(*parse_fn)(const uint8_t *, uint64_t, struct skott_json_error *);
typedef void (*free_fn)(void *);
typedef uint32_t (*type_fn)(const void *);
typedef uint32_t (*span_fn)(const void *, uint64_t *, uint64_t *);
typedef double (*f64_fn)(const void *);

static validate_fn p_validate;
static parse_fn p_parse;
static free_fn p_free;
static type_fn p_type;
static span_fn p_strspan, p_numspan;
static f64_fn p_f64;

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

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
    if (size > 65536) return 0;
    struct skott_json_error err = {0, 0};
    uint32_t rc = p_validate(data, size, &err);
    if (rc != 0 && (err.code < 1 || err.code > 8 || err.offset > size)) abort();
    void *doc = p_parse(data, size, &err);
    if ((rc == 0) != (doc != NULL)) abort();
    if (!doc) {
        if (err.code < 1 || err.code > 8 || err.offset > size) abort();
        return 0;
    }
    uint64_t s = 0, l = 0;
    if (p_type(doc) > 5) abort();
    if (p_strspan(doc, &s, &l) && s + l > size) abort();
    if (p_numspan(doc, &s, &l) && s + l > size) abort();
    (void)p_f64(doc);
    p_free(doc);
    return 0;
}
