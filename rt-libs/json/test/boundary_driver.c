/* E07-S02 boundary stress driver (backs the AC6 "1M calls" wording).
 * Build: gcc -O2 -o boundary_driver boundary_driver.c -ldl -lm
 * Run:   ./boundary_driver <libskott_json.so> <target_calls> <corpus_dir>...
 * Loads the C ABI by dlopen, then makes >= target_calls boundary calls
 * (validate/parse/accessors/free) over the corpus files plus mutated
 * copies and fresh random buffers (random lengths incl. 0 and NULL/len
 * edge cases). Asserts validate/parse agreement and error-record bounds
 * (code 1..8, offset <= len) on every call. Prints one BOUNDARY line:
 *   BOUNDARY calls=N validate=N parse=N accessors=N free=N crashes=N
 * (crashes=1 + exit 70 via the fatal-signal handler if a call dies)
 *            live_handles=0 rss_start_kb=N rss_end_kb=N
 * Exit 0 iff calls >= target and every assertion held. */
#include <dlfcn.h>
#include <dirent.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <signal.h>
#include <unistd.h>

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

static uint64_t n_calls, n_validate, n_parse, n_accessors, n_free, n_live;
static uint64_t failures;

/* Real crash detection (not a literal crashes=0): a fatal signal
 * prints the BOUNDARY line with crashes=1 and exits 70, so the
 * gate consumer (rc==0 + BOUNDARY_OK) can never pass a crashed
 * run. Reaching the normal print means every call returned. */
static void on_fatal_signal(int sig) {
    char buf[512];
    int n = snprintf(buf, sizeof buf,
        "BOUNDARY calls=%llu validate=%llu parse=%llu accessors=%llu free=%llu crashes=1 failures=%llu live_handles=%llu rss_start_kb=%ld rss_end_kb=%ld signal=%d\n",
        (unsigned long long)n_calls, (unsigned long long)n_validate,
        (unsigned long long)n_parse, (unsigned long long)n_accessors,
        (unsigned long long)n_free, (unsigned long long)failures,
        (unsigned long long)n_live, -1L, -1L, sig);
    if (n > 0) { ssize_t w = write(STDOUT_FILENO, buf, (size_t)n); (void)w; }
    _exit(70);
}

static uint64_t rng_state = 0x9E3779B97F4A7C15ULL;
static uint64_t rng_next(void) { /* xorshift64*, deterministic */
    uint64_t x = rng_state;
    x ^= x >> 12; x ^= x << 25; x ^= x >> 27;
    rng_state = x;
    return x * 0x2545F4914F6CDD1DULL;
}

static long rss_kb(void) {
    FILE *f = fopen("/proc/self/status", "r");
    if (!f) return -1;
    char line[256];
    long v = -1;
    while (fgets(line, sizeof line, f)) {
        if (sscanf(line, "VmRSS: %ld", &v) == 1) break;
    }
    fclose(f);
    return v;
}

static void fail(const char *what, uint64_t a, uint64_t b) {
    printf("FAIL %s a=%llu b=%llu\n", what, (unsigned long long)a, (unsigned long long)b);
    failures++;
}

static void exercise(const uint8_t *data, uint64_t len) {
    struct skott_json_error err = {0, 0};
    uint64_t s = 0, l = 0;
    uint32_t rc = p_validate(data, len, &err); n_calls++; n_validate++;
    if (rc != 0 && (err.code < 1 || err.code > 8 || err.offset > len))
        fail("validate error record out of bounds", err.code, err.offset);
    void *doc = p_parse(data, len, &err); n_calls++; n_parse++;
    if ((rc == 0) != (doc != NULL)) {
        fail("validate/parse disagree", rc, doc != NULL);
        if (doc) { p_free(doc); n_calls++; n_free++; }
        return;
    }
    if (!doc) {
        if (err.code < 1 || err.code > 8 || err.offset > len)
            fail("parse error record out of bounds", err.code, err.offset);
        return;
    }
    n_live++;
    uint32_t t = p_type(doc); n_calls++; n_accessors++;
    if (t > 5) fail("value_type out of range", t, 0);
    uint32_t r1 = p_strspan(doc, &s, &l); n_calls++; n_accessors++;
    if (r1 && s + l > len) fail("string span out of bounds", s, l);
    uint64_t s2 = 0, l2 = 0;
    uint32_t r2 = p_numspan(doc, &s2, &l2); n_calls++; n_accessors++;
    if (r2 && s2 + l2 > len) fail("number span out of bounds", s2, l2);
    (void)p_f64(doc); n_calls++; n_accessors++;
    p_free(doc); n_calls++; n_free++;
    n_live--;
}

struct blob { uint8_t *data; uint64_t len; };
static struct blob *corpus;
static size_t n_corpus;

static void load_dir(const char *dir) {
    DIR *d = opendir(dir);
    if (!d) { printf("FAIL cannot open corpus dir %s\n", dir); failures++; return; }
    struct dirent *e;
    while ((e = readdir(d))) {
        if (e->d_name[0] == '.') continue;
        char path[1024];
        snprintf(path, sizeof path, "%s/%s", dir, e->d_name);
        struct stat st;
        if (stat(path, &st) != 0 || !S_ISREG(st.st_mode)) continue;
        FILE *f = fopen(path, "rb");
        if (!f) continue;
        uint8_t *buf = malloc(st.st_size ? st.st_size : 1);
        if (fread(buf, 1, st.st_size, f) != (size_t)st.st_size) { fclose(f); free(buf); continue; }
        fclose(f);
        corpus = realloc(corpus, (n_corpus + 1) * sizeof *corpus);
        corpus[n_corpus].data = buf;
        corpus[n_corpus].len = st.st_size;
        n_corpus++;
    }
    closedir(d);
}

int main(int argc, char **argv) {
    signal(SIGSEGV, on_fatal_signal);
    signal(SIGABRT, on_fatal_signal);
    signal(SIGBUS, on_fatal_signal);
    signal(SIGILL, on_fatal_signal);
    signal(SIGFPE, on_fatal_signal);
    if (argc < 4) {
        fprintf(stderr, "usage: boundary_driver <lib.so> <target_calls> <corpus_dir>...\n");
        return 64;
    }
    const char *so = argv[1];
    uint64_t target = strtoull(argv[2], NULL, 10);
    void *h = dlopen(so, RTLD_NOW);
    if (!h) { fprintf(stderr, "dlopen failed: %s\n", dlerror()); return 1; }
    p_validate = (validate_fn)dlsym(h, "skott_json_validate");
    p_parse = (parse_fn)dlsym(h, "skott_json_parse");
    p_free = (free_fn)dlsym(h, "skott_json_free_handle");
    p_type = (type_fn)dlsym(h, "skott_json_value_type");
    p_strspan = (span_fn)dlsym(h, "skott_json_string_span");
    p_numspan = (span_fn)dlsym(h, "skott_json_number_span");
    p_f64 = (f64_fn)dlsym(h, "skott_json_number_f64");
    if (!p_validate || !p_parse || !p_free || !p_type || !p_strspan || !p_numspan || !p_f64) {
        fprintf(stderr, "dlsym failed: %s\n", dlerror()); return 2;
    }
    for (int i = 3; i < argc; i++) load_dir(argv[i]);
    if (n_corpus == 0) { fprintf(stderr, "empty corpus\n"); return 2; }
    printf("BOUNDARY corpus_files=%zu target=%llu\n", n_corpus, (unsigned long long)target);

    /* NULL/len edge cases (counted as boundary calls too). */
    struct skott_json_error err = {0, 0};
    uint64_t s = 0, l = 0;
    /* len==0 is the empty slice: core rejects it UNEXPECTED_END@0. */
    if (p_validate(NULL, 0, &err) != 1 || err.code != 1 || err.offset != 0) fail("validate(NULL,0)!=1", err.code, err.offset);
    n_calls++; n_validate++;
    if (p_validate(NULL, 5, &err) != 2 || err.code != 2) fail("validate(NULL,5)!=2", err.code, 0);
    n_calls++; n_validate++;
    if (p_parse(NULL, 0, &err) != NULL || err.code != 1) fail("parse(NULL,0) not null+code1", err.code, 1);
    n_calls++; n_parse++;
    if (p_parse(NULL, 5, &err) != NULL || err.code != 2) fail("parse(NULL,5) not null+code2", err.code, 2);
    n_calls++; n_parse++;
    if (p_type(NULL) != 6) fail("value_type(NULL)!=6", 0, 0);
    n_calls++; n_accessors++;
    if (p_strspan(NULL, &s, &l) != 0 || p_numspan(NULL, &s, &l) != 0) fail("span(NULL)!=0", 0, 0);
    n_calls += 2; n_accessors += 2;
    if (!isnan(p_f64(NULL))) fail("number_f64(NULL) not NaN", 0, 0);
    n_calls++; n_accessors++;
    p_free(NULL); n_calls++; n_free++;

    long rss0 = rss_kb();
    uint8_t buf[8192];
    while (n_calls < target) {
        uint64_t mode = rng_next() % 100;
        if (mode < 45) { /* corpus file as-is */
            const struct blob *b = &corpus[rng_next() % n_corpus];
            exercise(b->data, b->len);
        } else if (mode < 80) { /* mutated corpus copy */
            const struct blob *b = &corpus[rng_next() % n_corpus];
            uint64_t len = b->len;
            if (len > sizeof buf - 64) len = sizeof buf - 64;
            memcpy(buf, b->data, len);
            uint64_t ops = 1 + rng_next() % 8;
            for (uint64_t k = 0; k < ops && len > 0; k++) {
                uint64_t op = rng_next() % 3;
                uint64_t pos = rng_next() % len;
                if (op == 0) buf[pos] = (uint8_t)rng_next();
                else if (op == 1 && len > 1) { memmove(buf + pos, buf + pos + 1, len - pos - 1); len--; }
                else if (len + 1 < sizeof buf) { memmove(buf + pos + 1, buf + pos, len - pos); buf[pos] = (uint8_t)rng_next(); len++; }
            }
            if (rng_next() % 4 == 0 && len > 0) len = rng_next() % len; /* truncation */
            exercise(buf, len);
        } else { /* fresh random buffer, random length incl. 0 */
            uint64_t len;
            uint64_t r = rng_next() % 100;
            if (r < 5) len = 0;
            else if (r < 90) len = rng_next() % 512;
            else len = 512 + rng_next() % 4096;
            for (uint64_t i = 0; i < len; i++) buf[i] = (uint8_t)rng_next();
            exercise(buf, len);
        }
        if (failures > 20) { printf("BOUNDARY_ABORT failures=%llu\n", (unsigned long long)failures); return 5; }
    }
    long rss1 = rss_kb();
    if (n_live != 0) fail("live handles at end", n_live, 0);
    printf("BOUNDARY calls=%llu validate=%llu parse=%llu accessors=%llu free=%llu crashes=%llu failures=%llu live_handles=%llu rss_start_kb=%ld rss_end_kb=%ld\n",
           (unsigned long long)n_calls, (unsigned long long)n_validate, (unsigned long long)n_parse,
           (unsigned long long)n_accessors, (unsigned long long)n_free,
           (unsigned long long)0 /* crashes: fatal-signal handler reports 1 */,
           (unsigned long long)failures, (unsigned long long)n_live, rss0, rss1);
    if (failures || n_calls < target) return 6;
    printf("BOUNDARY_OK\n");
    return 0;
}
