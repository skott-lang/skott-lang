/* skott_json.h -- C ABI for the Skott JSON library (linux-x64 glibc only).
 *
 * The proved core validates RFC 8259 JSON. The boundary functions
 * below are unproved trusted-boundary code (rt-libs/json/exports):
 * wording is "core proved, boundary tested (1M calls, fuzz)" and the
 * joined .so is not covered by a theorem.
 *
 * Layout is stable for ABI version 1 (see skott_json_abi_version).
 * Error codes are the stable numbers from the JSON core
 * (rt-libs/json/README.md, "Error codes"): the header diff against
 * that table is empty and is checked by test/check-cabi.py.
 */
#ifndef SKOTT_JSON_H
#define SKOTT_JSON_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Stable ABI version reported by skott_json_abi_version(). */
#define SKOTT_JSON_ABI_VERSION 1u

/* Error record written to caller memory. Stable layout:
 * code (u32) at offset 0, offset (u64) at offset 8, size 16. */
struct skott_json_error {
    uint32_t code;
    uint64_t offset;
};

/* Error codes (stable numbers, same table as the core README). */
enum skott_json_error_code {
    SKOTT_JSON_OK = 0,             /* no error */
    SKOTT_JSON_UNEXPECTED_END = 1, /* input ended where more bytes were required */
    SKOTT_JSON_BAD_TOKEN = 2,      /* a byte that cannot appear in this position */
    SKOTT_JSON_BAD_STRING = 3,     /* a raw control byte (< 0x20) inside a string */
    SKOTT_JSON_DEPTH = 4,          /* nesting beyond MAX_DEPTH (128) */
    SKOTT_JSON_BAD_ESCAPE = 5,     /* an invalid escape or \u hex digit in a string */
    SKOTT_JSON_BAD_UTF8 = 6,       /* invalid UTF-8 inside a string */
    SKOTT_JSON_BAD_NUMBER = 7,     /* a malformed number */
    SKOTT_JSON_BAD_LITERAL = 8,    /* a malformed true/false/null literal */
};

/* Value-kind codes returned by skott_json_value_type. */
enum skott_json_value_kind {
    SKOTT_JSON_VALUE_NULL = 0,
    SKOTT_JSON_VALUE_BOOL = 1,
    SKOTT_JSON_VALUE_NUMBER = 2,
    SKOTT_JSON_VALUE_STRING = 3,
    SKOTT_JSON_VALUE_ARRAY = 4,
    SKOTT_JSON_VALUE_OBJECT = 5,
    SKOTT_JSON_VALUE_INVALID = 6 /* not a value, or a null handle */
};

/* Opaque parse handle. Owned by the caller after a successful
 * skott_json_parse; release it only with skott_json_free_handle. */
struct skott_json_document;
typedef struct skott_json_document skott_json_document_t;

/* ABI version of the loaded library; check it at load time. */
uint32_t skott_json_abi_version(void);

/* Validate raw bytes (ptr may be NULL only when len is 0).
 * Returns 0 on ok, else the stable error code. When out is not
 * NULL, *out receives {code, offset}; on success *out is untouched
 * by the library (except that a NULL ptr with len > 0 writes
 * BAD_TOKEN at offset 0). */
uint32_t skott_json_validate(const uint8_t *ptr, uint64_t len,
                             struct skott_json_error *out);

/* Parse raw bytes (same pointer rules as validate). On success
 * returns an owned handle to free with skott_json_free_handle.
 * On error returns NULL and, when out is not NULL, *out receives
 * {code, offset}. Accepts exactly the inputs validate accepts. */
skott_json_document_t *skott_json_parse(const uint8_t *ptr, uint64_t len,
                                        struct skott_json_error *out);

/* Free a handle from skott_json_parse. NULL is a no-op. */
void skott_json_free_handle(skott_json_document_t *handle);

/* Top-level value kind code (enum skott_json_value_kind);
 * a NULL handle yields SKOTT_JSON_VALUE_INVALID. */
uint32_t skott_json_value_type(const skott_json_document_t *handle);

/* Raw inner span of a top-level string (escapes undecoded):
 * writes *start_out / *len_out (either may be NULL) and returns 1,
 * or returns 0 when the value is not a string / handle is NULL.
 * The span offsets into the bytes given to skott_json_parse. */
uint32_t skott_json_string_span(const skott_json_document_t *handle,
                                uint64_t *start_out, uint64_t *len_out);

/* Exact text span of a top-level number; same contract as
 * skott_json_string_span. */
uint32_t skott_json_number_span(const skott_json_document_t *handle,
                                uint64_t *start_out, uint64_t *len_out);

/* f64 value of a top-level number, or NaN when the value is not a
 * number / handle is NULL. Boundary code: the proved core keeps
 * numbers as text. */
double skott_json_number_f64(const skott_json_document_t *handle);

/* Number of top-level array elements; 0 when not an array or the
 * handle is NULL. */
uint64_t skott_json_array_len(const skott_json_document_t *handle);

/* Raw span of the idx-th top-level array element; same contract
 * as skott_json_string_span, returning 0 when idx is out of range. */
uint32_t skott_json_array_item(const skott_json_document_t *handle,
                               uint64_t idx,
                               uint64_t *start_out, uint64_t *len_out);

/* Raw span of the value for key (key_len raw key bytes, escapes
 * undecoded; key may be NULL only when key_len is 0) in a top-level
 * object; same contract as skott_json_string_span, returning 0
 * when the key is absent. */
uint32_t skott_json_object_get(const skott_json_document_t *handle,
                               const uint8_t *key, uint64_t key_len,
                               uint64_t *start_out, uint64_t *len_out);

#ifdef __cplusplus
}
#endif

#endif /* SKOTT_JSON_H */
