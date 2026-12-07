#ifndef LESELANG_OPERATIONS_WIRE_H
#define LESELANG_OPERATIONS_WIRE_H

#include <cJSON.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Decode one worker metadata object from a UTF-8 byte slice. Accepts at most
 * 512 KiB, 32 nested containers and 32 fields per object. Duplicate keys and
 * NUL string data fail. Metadata uses unsigned integer tokens represented by
 * cJSON as doubles. Check each field's schema and range before use. Exact
 * operation u64 values travel as decimal strings. Returns
 * NULL on rejection. The caller owns the result and releases it with cJSON_Delete. */
cJSON *lese_wire_parse_object(const char *bytes, size_t length);

/* Parse a canonical decimal string slice. Failure leaves the result untouched. */
bool lese_wire_parse_u64(const char *text, size_t length, uint64_t *result);

enum { LESE_WIRE_U64_CAPACITY = 21 };
/* Write NUL-terminated decimal text. Return the number of digits. */
size_t lese_wire_format_u64(uint64_t value, char buffer[LESE_WIRE_U64_CAPACITY]);

#ifdef __cplusplus
}
#endif
#endif
