/* E07-S03 AC1: C ABI test covering every function in
 * include/skott_json.h, linked directly against libskott_json.so.
 * Build (on the run host, next to the .so):
 *   cc -O2 -Wall -Wextra -I<include> -o c_abi_test c_abi_test.c \
 *      -L. -lskott_json -Wl,-rpath,'$ORIGIN' -lm
 * Run: ./c_abi_test            (fixed unit cases)
 *      ./c_abi_test --real <dir> (E07-S04 AC1 corpus, same CASE
 *      `real` lines the Node harness prints, for diffing)
 * Prints one CASE line per behaviour (the .NET console test prints
 * the same CASE lines for the same inputs; the runner diffs them)
 * and C_ABI_OK on success. Exit 0 iff every check passes. */
#include <dirent.h>
#include <math.h>
#include <stddef.h>
#include <stdlib.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "skott_json.h"

static int failures;

static void expect(int cond, const char *what) {
    if (!cond) {
        printf("FAIL %s\n", what);
        failures++;
    }
}

static uint32_t validate_str(const char *s, struct skott_json_error *err) {
    return skott_json_validate((const uint8_t *)s, strlen(s), err);
}

/* E07-S04 AC1: `--real <dir>` mode. Runs validate/parse over every
 * .json file in <dir> (sorted) and prints one CASE line per file in
 * exactly the prefix format the Node harness prints
 * (`CASE real file=.. bytes=.. valid=.. kind=..`), so the two
 * outputs diff case by case. kind is the native value type, or -1
 * when the document is invalid. */
static int cmp_str(const void *a, const void *b) {
    return strcmp(*(const char *const *)a, *(const char *const *)b);
}

static int run_real(const char *dir) {
    DIR *d = opendir(dir);
    if (!d) { printf("FAIL cannot open %s\n", dir); return 4; }
    char *names[256];
    size_t n = 0;
    struct dirent *ent;
    while ((ent = readdir(d)) != NULL) {
        size_t len = strlen(ent->d_name);
        if (len > 5 && strcmp(ent->d_name + len - 5, ".json") == 0 && n < 256) {
            names[n++] = ent->d_name;
        }
    }
    closedir(d);
    /* readdir storage is reused: copy names before sorting. */
    char *owned[256];
    for (size_t i = 0; i < n; i++) { owned[i] = strdup(names[i]); if (!owned[i]) return 4; }
    qsort(owned, n, sizeof(char *), cmp_str);
    int checked = 0;
    for (size_t i = 0; i < n; i++) {
        char path[1024];
        snprintf(path, sizeof path, "%s/%s", dir, owned[i]);
        FILE *f = fopen(path, "rb");
        if (!f) { printf("FAIL cannot read %s\n", path); return 4; }
        fseek(f, 0, SEEK_END);
        long size = ftell(f);
        fseek(f, 0, SEEK_SET);
        uint8_t *buf = malloc(size > 0 ? (size_t)size : 1);
        if (!buf) { fclose(f); return 4; }
        if (fread(buf, 1, (size_t)size, f) != (size_t)size) { fclose(f); free(buf); return 4; }
        fclose(f);
        struct skott_json_error err = {0, 0};
        uint32_t rc = skott_json_validate(buf, (uint64_t)size, &err);
        int valid = (rc == 0);
        int kind = -1;
        if (valid) {
            skott_json_document_t *doc = skott_json_parse(buf, (uint64_t)size, &err);
            if (doc) { kind = (int)skott_json_value_type(doc); skott_json_free_handle(doc); }
            else valid = 0;
        }
        printf("CASE real file=%s bytes=%ld valid=%d kind=%d\n", owned[i], size, valid, kind);
        free(buf);
        free(owned[i]);
        checked++;
    }
    printf("C_REAL_CHECKED count=%d\n", checked);
    printf("C_REAL_OK\n");
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 3 && strcmp(argv[1], "--real") == 0) return run_real(argv[2]);
    /* Struct layout is part of the frozen ABI. */
    expect(sizeof(struct skott_json_error) == 16, "error struct size==16");
    expect(offsetof(struct skott_json_error, offset) == 8, "error offset at 8");

    uint32_t abi = skott_json_abi_version();
    printf("CASE abi_version=%u\n", abi);
    expect(abi == SKOTT_JSON_ABI_VERSION && abi == 1, "abi_version==1");

    struct skott_json_error err = {99, 99};
    const char *good = "[1, 2.5, \"x\"]";
    uint32_t rc = validate_str(good, &err);
    printf("CASE validate_good rc=%u\n", rc);
    expect(rc == 0, "validate good");

    const char *bad = "[1,";
    err.code = 0; err.offset = 0;
    rc = validate_str(bad, &err);
    printf("CASE validate_bad rc=%u code=%u offset=%llu\n", rc, err.code,
           (unsigned long long)err.offset);
    expect(rc == 1 && err.code == SKOTT_JSON_UNEXPECTED_END && err.offset == 3,
           "validate bad -> unexpected-end@3");

    /* Slice edge cases: NULL with len>0, empty input. */
    err.code = 0; err.offset = 99;
    rc = skott_json_validate(NULL, 3, &err);
    printf("CASE validate_null rc=%u code=%u offset=%llu\n", rc, err.code,
           (unsigned long long)err.offset);
    expect(rc == SKOTT_JSON_BAD_TOKEN && err.code == 2 && err.offset == 0,
           "validate NULL+len -> bad-token@0");

    err.code = 0; err.offset = 99;
    rc = skott_json_validate((const uint8_t *)"", 0, &err);
    printf("CASE validate_empty rc=%u code=%u offset=%llu\n", rc, err.code,
           (unsigned long long)err.offset);
    expect(rc == SKOTT_JSON_UNEXPECTED_END && err.offset == 0, "validate empty");

    /* Number parse + accessors. */
    const char *num = "-0.5e-2";
    skott_json_document_t *doc = skott_json_parse((const uint8_t *)num, strlen(num), &err);
    expect(doc != NULL, "parse number");
    if (doc) {
        uint64_t s = 0, l = 0;
        uint32_t kind = skott_json_value_type(doc);
        uint32_t has = skott_json_number_span(doc, &s, &l);
        double v = skott_json_number_f64(doc);
        printf("CASE parse_number kind=%u span=%llu:%llu f64=%.17g\n", kind,
               (unsigned long long)s, (unsigned long long)l, v);
        expect(kind == SKOTT_JSON_VALUE_NUMBER, "value_type number==2");
        expect(has == 1 && s == 0 && l == strlen(num), "number_span");
        expect(v < -0.0049 && v > -0.0051, "number_f64 ~ -0.005");
        expect(skott_json_string_span(doc, &s, &l) == 0, "string_span on number==0");
        expect(skott_json_array_len(doc) == 0, "array_len on number==0");
        skott_json_free_handle(doc);
    }

    /* String parse + accessor. */
    const char *str = "\"hi\"";
    doc = skott_json_parse((const uint8_t *)str, strlen(str), &err);
    expect(doc != NULL, "parse string");
    if (doc) {
        uint64_t s = 0, l = 0;
        uint32_t kind = skott_json_value_type(doc);
        uint32_t has = skott_json_string_span(doc, &s, &l);
        printf("CASE parse_string kind=%u span=%llu:%llu\n", kind,
               (unsigned long long)s, (unsigned long long)l);
        expect(kind == SKOTT_JSON_VALUE_STRING, "value_type string==3");
        expect(has == 1 && s == 1 && l == 2, "string_span hi");
        skott_json_free_handle(doc);
    }

    /* Array accessors. */
    const char *arr = "[10,20,30]";
    doc = skott_json_parse((const uint8_t *)arr, strlen(arr), &err);
    expect(doc != NULL, "parse array");
    if (doc) {
        uint64_t s = 0, l = 0;
        uint32_t kind = skott_json_value_type(doc);
        uint64_t n = skott_json_array_len(doc);
        uint32_t has1 = skott_json_array_item(doc, 1, &s, &l);
        uint64_t s1 = s, l1 = l;
        uint32_t has_oob = skott_json_array_item(doc, 3, &s, &l);
        printf("CASE parse_array kind=%u len=%llu item1=%u span=%llu:%llu item_oob=%u\n",
               kind, (unsigned long long)n, has1,
               (unsigned long long)s1, (unsigned long long)l1, has_oob);
        expect(kind == SKOTT_JSON_VALUE_ARRAY, "value_type array==4");
        expect(n == 3, "array_len==3");
        expect(has1 == 1 && s1 == 4 && l1 == 2, "array_item 1 span 4:2");
        expect(has_oob == 0, "array_item oob==0");
        skott_json_free_handle(doc);
    }

    /* Object accessor. */
    const char *obj = "{\"a\":1,\"b\":[2]}";
    doc = skott_json_parse((const uint8_t *)obj, strlen(obj), &err);
    expect(doc != NULL, "parse object");
    if (doc) {
        uint64_t s = 0, l = 0;
        uint32_t kind = skott_json_value_type(doc);
        uint32_t has_b = skott_json_object_get(doc, (const uint8_t *)"b", 1, &s, &l);
        uint64_t sb = s, lb = l;
        uint32_t has_missing = skott_json_object_get(doc, (const uint8_t *)"zz", 2, &s, &l);
        printf("CASE parse_object kind=%u get_b=%u span=%llu:%llu get_missing=%u\n",
               kind, has_b, (unsigned long long)sb, (unsigned long long)lb, has_missing);
        expect(kind == SKOTT_JSON_VALUE_OBJECT, "value_type object==5");
        expect(has_b == 1 && sb == 11 && lb == 3, "object_get b span 11:3");
        expect(has_missing == 0, "object_get missing==0");
        skott_json_free_handle(doc);
    }

    /* Parse failure + NULL-handle behaviour of every accessor. */
    err.code = 0; err.offset = 0;
    doc = skott_json_parse((const uint8_t *)bad, strlen(bad), &err);
    printf("CASE parse_bad null=%d code=%u offset=%llu\n", doc == NULL,
           err.code, (unsigned long long)err.offset);
    expect(doc == NULL && err.code == 1 && err.offset == 3, "parse bad -> null+code1");
    skott_json_free_handle(NULL); /* must be a no-op */

    uint64_t s = 7, l = 7;
    int nulls_ok = skott_json_value_type(NULL) == SKOTT_JSON_VALUE_INVALID &&
                   skott_json_string_span(NULL, &s, &l) == 0 &&
                   skott_json_number_span(NULL, &s, &l) == 0 &&
                   skott_json_array_item(NULL, 0, &s, &l) == 0 &&
                   skott_json_object_get(NULL, (const uint8_t *)"a", 1, &s, &l) == 0 &&
                   skott_json_array_len(NULL) == 0 &&
                   isnan(skott_json_number_f64(NULL));
    printf("CASE null_handle ok=%d\n", nulls_ok);
    expect(nulls_ok, "NULL handle accessors");

    if (failures) {
        printf("C_ABI_FAIL failures=%d\n", failures);
        return 4;
    }
    printf("C_ABI_OK\n");
    return 0;
}
