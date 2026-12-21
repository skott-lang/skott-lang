/* E07-S03 AC5: seeded fuzz driver for skott_json_validate/parse.
 * Build (on the run host, next to the .so):
 *   cc -O2 -Wall -Wextra -I<include> -o fuzz_seed_driver \
 *      fuzz_seed_driver.c -L. -lskott_json -Wl,-rpath,'$ORIGIN'
 * Run: ./fuzz_seed_driver [inputs]
 * Generates `inputs` (default 100000) random and mutated inputs
 * from the fixed seed below (committed; same seed => same inputs)
 * and passes each to validate and parse.
 *
 * Detection is real, not printed literals:
 *  - the loop runs in a forked worker; the parent reads the
 *    child's wait status. crashes=1 iff the worker died by a
 *    signal (crashed_iter names the input in flight, from
 *    shared memory the worker updates before every input).
 *  - EVERY call (validate AND parse) is timed by the worker;
 *    elapsed > 1 s increments timeouts.
 *  - the parent watches shared call_start while the worker is
 *    in a call: a call still running after 1 s is a hang --
 *    timeouts++ and the worker is killed.
 *  - oob counts error records violating the contract (code > 8,
 *    code != returned rc, offset > len, parse-side likewise)
 *    and validate/parse disagreements, all from observed values.
 * Exits non-zero (FUZZ_SEED_FAIL) on any of the above or if the
 * worker did not complete every input. */
#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <signal.h>
#include <time.h>
#include <unistd.h>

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

/* Parent/child shared state (worker writes, parent watches). */
struct fuzz_shared {
    volatile long iter;          /* input in flight (0-based) */
    volatile int in_call;        /* worker is inside the library */
    volatile double call_start;  /* CLOCK_MONOTONIC seconds */
    long ok, err, timeouts, oob, disagreements;
};

static void worker_run(struct fuzz_shared *sh, long inputs) {
    static uint8_t buf[8192];

    for (long iter = 0; iter < inputs; iter++) {
        sh->iter = iter;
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

        /* Timed validate. */
        struct skott_json_error err = {0, 0};
        sh->call_start = now_seconds();
        sh->in_call = 1;
        double t0 = now_seconds();
        uint32_t rc = skott_json_validate(buf, len, &err);
        double elapsed = now_seconds() - t0;
        sh->in_call = 0;
        if (elapsed > 1.0) sh->timeouts++;

        if (rc == 0) {
            sh->ok++;
        } else {
            sh->err++;
            if (err.code > 8 || err.offset > len) sh->oob++;
            /* The returned code and the record must agree. */
            if (err.code != rc) sh->oob++;
        }

        /* Timed parse: accept exactly what validate accepts, and
         * its error record must obey the same bounds. */
        struct skott_json_error perr = {0, 0};
        sh->call_start = now_seconds();
        sh->in_call = 1;
        t0 = now_seconds();
        skott_json_document_t *doc = skott_json_parse(buf, len, &perr);
        double pelapsed = now_seconds() - t0;
        sh->in_call = 0;
        if (pelapsed > 1.0) sh->timeouts++;
        if ((rc == 0) != (doc != NULL)) sh->disagreements++;
        if (doc) {
            skott_json_free_handle(doc);
        } else if (perr.code > 8 || perr.offset > len || perr.code != rc) {
            sh->oob++;
        }
    }
    sh->iter = inputs; /* completed marker */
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
    fflush(stdout);

    struct fuzz_shared *sh = mmap(NULL, sizeof(*sh), PROT_READ | PROT_WRITE,
                                  MAP_SHARED | MAP_ANONYMOUS, -1, 0);
    if (sh == MAP_FAILED) {
        fprintf(stderr, "fuzz_seed_driver: mmap failed\n");
        return 1;
    }
    sh->iter = -1;

    pid_t pid = fork();
    if (pid < 0) {
        fprintf(stderr, "fuzz_seed_driver: fork failed\n");
        return 1;
    }
    if (pid == 0) {
        worker_run(sh, inputs);
        _exit(0);
    }

    /* Supervise: reap the worker, and kill it if a single call
     * has been in flight for over 1 s (a hang the worker's own
     * timing cannot report because it never returns). */
    int status = 0;
    long hang_iter = -1;
    for (;;) {
        pid_t done = waitpid(pid, &status, WNOHANG);
        if (done == pid) break;
        if (done < 0) {
            fprintf(stderr, "fuzz_seed_driver: waitpid failed\n");
            return 1;
        }
        if (sh->in_call && now_seconds() - sh->call_start > 1.0) {
            hang_iter = sh->iter;
            sh->timeouts++;
            kill(pid, SIGKILL);
            while (waitpid(pid, &status, 0) < 0) { /* reap */ }
            break;
        }
        struct timespec nap = {0, 2000000}; /* 2 ms poll */
        nanosleep(&nap, NULL);
    }

    /* crashes is derived from the wait status, never assumed. */
    long crashes = 0;
    long crash_signal = 0;
    long crashed_iter = -1;
    if (hang_iter < 0 && WIFSIGNALED(status)) {
        crashes = 1;
        crash_signal = WTERMSIG(status);
        crashed_iter = sh->iter;
    }
    long completed = sh->iter < 0 ? 0 : (sh->iter > inputs ? inputs : sh->iter);
    if (WIFEXITED(status) && WEXITSTATUS(status) == 0) completed = inputs;

    long n_ok = sh->ok, n_err = sh->err, n_timeouts = sh->timeouts;
    long n_oob = sh->oob, n_dis = sh->disagreements;
    printf("FUZZ_SEED_RESULT seed=%u inputs=%ld ok=%ld err=%ld crashes=%ld "
           "timeouts=%ld oob=%ld disagreements=%ld completed=%ld "
           "crashed_iter=%ld crash_signal=%ld hang_iter=%ld\n",
           FUZZ_SEED, inputs, n_ok, n_err, crashes,
           n_timeouts, n_oob, n_dis,
           completed, crashed_iter, crash_signal, hang_iter);
    munmap(sh, sizeof(*sh));

    if (crashes || n_timeouts || n_oob || n_dis ||
        completed < inputs) {
        printf("FUZZ_SEED_FAIL\n");
        return 4;
    }
    printf("FUZZ_SEED_OK\n");
    return 0;
}
