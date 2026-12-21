/* E07-S03 AC5: seeded fuzz driver for skott_json_validate.
 * Build (on the run host, next to the .so):
 *   cc -O2 -Wall -Wextra -I<include> -o fuzz_seed_driver \
 *      fuzz_seed_driver.c -L. -lskott_json -Wl,-rpath,'$ORIGIN'
 * Run: ./fuzz_seed_driver [inputs]
 * Generates `inputs` (default 100000) random and mutated inputs
 * from the fixed seed below (committed; same seed => same inputs),
 * passes each to validate (and parse, for agreement), and fails on
 * any crash (implicit: process dies), any single call over 1 s, or
 * any out-of-bounds report (error code > 8 or offset > len, or a
 * validate/parse disagreement). Prints counts and the seed. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "skott_json.h"

/* Fixed seed, committed in the repo (E07-S03 AC5). */
#define FUZZ_SEED 20261221u

static uint64_t rng_state = FUZZ_SEED;

static uint64_t rng_next(void) {
    /* xorshift64* -- deterministic for a fixed seed. */
    uint64_t x = rng_state;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    rng_state = x;
    return x * UINT64_C(2685821657736338717);
}

static uint64_t rng_below(uint64_t n) { return n ? rng_next() % n : 0; }

static const char *templates[] = {
    "\"hello\"",
    "-0.5e-2",
    "[1, 2.5, \"x\", true, null]",
    "{\"a\":1,\"b\":[2,{\"c\":\"\\u0041\"}]}",
    "[[[[[[[[[[1]]]]]]]]]]",
    "\"escapes: \\\\ \\\" \\n \\u00e9\"",
    "12345678901234567890.5e+10",
    "{\"nested\":{\"deep\":[{},[],\"\"]}}",
};
#define N_TEMPLATES (sizeof(templates) / sizeof(templates[0]))

static double now_seconds(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

int main(int argc, char **argv) {
    long inputs = 100000;
    if (argc == 2) {
        inputs = strtol(argv[1], NULL, 10);
        if (inputs <= 0) {
            fprintf(stderr, "usage: fuzz_seed_driver [positive-inputs]\n");
            return 64;
        }
    }

    printf("FUZZ_SEED abi_version=%u seed=%u inputs=%ld\n",
           skott_json_abi_version(), FUZZ_SEED, inputs);

    static uint8_t buf[8192];
    long ok = 0, err_count = 0, timeouts = 0, oob = 0, disagreements = 0;

    for (long iter = 0; iter < inputs; iter++) {
        size_t len = 0;
        uint64_t mode = rng_below(5);
        if (mode == 0) {
            /* Pure random bytes. */
            len = rng_below(256);
            for (size_t i = 0; i < len; i++) buf[i] = (uint8_t)rng_next();
        } else if (mode == 1) {
            /* Deep nesting burst (depth-cap path). */
            len = rng_below(300);
            memset(buf, '[', len);
            if (len) buf[len - 1] = ']';
        } else {
            /* Mutated template: flips, truncation, splice. */
            const char *t = templates[rng_below(N_TEMPLATES)];
            size_t tlen = strlen(t);
            len = tlen < sizeof(buf) ? tlen : sizeof(buf) - 1;
            memcpy(buf, t, len);
            uint64_t muts = 1 + rng_below(8);
            for (uint64_t m = 0; m < muts && len > 0; m++) {
                uint64_t what = rng_below(4);
                size_t pos = (size_t)rng_below(len);
                if (what == 0) {
                    buf[pos] = (uint8_t)rng_next();
                } else if (what == 1) {
                    /* Delete a byte. */
                    memmove(buf + pos, buf + pos + 1, len - pos - 1);
                    len--;
                } else if (what == 2 && len + 1 < sizeof(buf)) {
                    /* Insert a byte. */
                    memmove(buf + pos + 1, buf + pos, len - pos);
                    buf[pos] = (uint8_t)rng_next();
                    len++;
                } else {
                    /* Truncate here. */
                    len = pos;
                    break;
                }
            }
        }

        struct skott_json_error err = {0, 0};
        double t0 = now_seconds();
        uint32_t rc = skott_json_validate(buf, len, &err);
        double elapsed = now_seconds() - t0;
        if (elapsed > 1.0) timeouts++;

        if (rc == 0) {
            ok++;
        } else {
            err_count++;
            if (err.code > 8 || err.offset > len) oob++;
            /* The returned code and the record must agree. */
            if (err.code != rc) oob++;
        }

        /* Parse must accept exactly what validate accepts. */
        struct skott_json_error perr = {0, 0};
        skott_json_document_t *doc = skott_json_parse(buf, len, &perr);
        if ((rc == 0) != (doc != NULL)) disagreements++;
        if (doc) skott_json_free_handle(doc);
    }

    printf("FUZZ_SEED_RESULT seed=%u inputs=%ld ok=%ld err=%ld crashes=0 "
           "timeouts=%ld oob=%ld disagreements=%ld\n",
           FUZZ_SEED, inputs, ok, err_count, timeouts, oob, disagreements);
    if (timeouts || oob || disagreements) {
        printf("FUZZ_SEED_FAIL\n");
        return 4;
    }
    printf("FUZZ_SEED_OK\n");
    return 0;
}
