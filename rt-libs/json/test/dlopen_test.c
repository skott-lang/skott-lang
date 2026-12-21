/* E07-S02 dlopen smoke test for the C ABI boundary crate.
 * Build: gcc -O2 -o dlopen_test dlopen_test.c -ldl
 * Run:   ./dlopen_test <libskott_json.so>
 * Asserts: abi version, validate ok/error records, parse handle
 * value_type / string span / number span / number f64, free.
 * Prints JSON_DLOPEN_OK and exits 0 on success. */
#include <dlfcn.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

struct skott_json_error { uint32_t code; uint64_t offset; };
typedef uint32_t (*validate_fn)(const uint8_t *, uint64_t, struct skott_json_error *);
typedef void *(*parse_fn)(const uint8_t *, uint64_t, struct skott_json_error *);
typedef void (*free_fn)(void *);
typedef uint32_t (*type_fn)(const void *);
typedef uint32_t (*span_fn)(const void *, uint64_t *, uint64_t *);
typedef double (*f64_fn)(const void *);
typedef uint32_t (*version_fn)(void);

static int failures;

static void expect(int cond, const char *what) {
    if (!cond) { printf("FAIL %s\n", what); failures++; }
}

int main(int argc, char **argv) {
    if (argc != 2) { fprintf(stderr, "usage: dlopen_test <libskott_json.so>\n"); return 64; }
    void *h = dlopen(argv[1], RTLD_NOW);
    if (!h) { fprintf(stderr, "dlopen failed: %s\n", dlerror()); return 1; }
    validate_fn validate = (validate_fn)dlsym(h, "skott_json_validate");
    parse_fn parse = (parse_fn)dlsym(h, "skott_json_parse");
    free_fn free_handle = (free_fn)dlsym(h, "skott_json_free_handle");
    type_fn value_type = (type_fn)dlsym(h, "skott_json_value_type");
    span_fn string_span = (span_fn)dlsym(h, "skott_json_string_span");
    span_fn number_span = (span_fn)dlsym(h, "skott_json_number_span");
    f64_fn number_f64 = (f64_fn)dlsym(h, "skott_json_number_f64");
    version_fn abi_version = (version_fn)dlsym(h, "skott_json_abi_version");
    if (!validate || !parse || !free_handle || !value_type || !string_span ||
        !number_span || !number_f64 || !abi_version) {
        fprintf(stderr, "dlsym failed: %s\n", dlerror()); return 2;
    }
    expect(abi_version() == 1, "abi_version==1");

    struct skott_json_error err = {99, 99};
    const char *good = "[1, 2.5, \"x\"]";
    expect(validate((const uint8_t *)good, strlen(good), &err) == 0, "validate good");

    const char *bad = "[1,";
    err.code = 0; err.offset = 0;
    uint32_t rc = validate((const uint8_t *)bad, strlen(bad), &err);
    expect(rc == 1 && err.code == 1 && err.offset == 3, "validate bad -> unexpected-end@3");

    const char *num = "-0.5e-2";
    void *doc = parse((const uint8_t *)num, strlen(num), &err);
    expect(doc != NULL, "parse number");
    if (doc) {
        expect(value_type(doc) == 2, "value_type number==2");
        uint64_t s = 0, l = 0;
        expect(number_span(doc, &s, &l) == 1 && s == 0 && l == strlen(num), "number_span");
        double v = number_f64(doc);
        expect(v < -0.0049 && v > -0.0051, "number_f64 ~ -0.005");
        free_handle(doc);
    }

    const char *str = "\"hi\"";
    doc = parse((const uint8_t *)str, strlen(str), &err);
    expect(doc != NULL, "parse string");
    if (doc) {
        expect(value_type(doc) == 3, "value_type string==3");
        uint64_t s = 0, l = 0;
        expect(string_span(doc, &s, &l) == 1 && s == 1 && l == 2, "string_span");
        free_handle(doc);
    }

    err.code = 0; err.offset = 0;
    doc = parse((const uint8_t *)bad, strlen(bad), &err);
    expect(doc == NULL && err.code == 1, "parse bad -> null + code 1");
    free_handle(NULL);

    if (dlclose(h) != 0) { fprintf(stderr, "dlclose failed\n"); return 3; }
    if (failures) { printf("JSON_DLOPEN_FAIL failures=%d\n", failures); return 4; }
    printf("JSON_DLOPEN_OK\n");
    return 0;
}
