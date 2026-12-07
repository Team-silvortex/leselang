#include <leselang/operations_wire.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

static bool digit(char c) { return c >= '0' && c <= '9'; }
static bool whitespace(char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; }

/* Check the spelling before cJSON represents numbers as doubles and strings
 * as NUL-terminated UTF-8. The input need not itself be NUL-terminated. */
static bool valid_lexemes(const char *bytes, size_t length) {
    bool quoted = false;
    unsigned depth = 0;
    for (size_t i = 0; i < length; ++i) {
        unsigned char c = (unsigned char)bytes[i];
        if (c == '"') {
            quoted = !quoted;
        } else if (quoted && c == '\\') {
            if (++i >= length) return false;
            if (bytes[i] == 'u') {
                if (length - i <= 4 || memcmp(bytes + i + 1, "0000", 4) == 0) return false;
                for (size_t n = 1; n <= 4; ++n) {
                    char hex = bytes[i+n];
                    if (!digit(hex) && !(hex >= 'a' && hex <= 'f') && !(hex >= 'A' && hex <= 'F'))
                        return false;
                }
                i += 4;
            }
        } else if (c >= 0x80) {
            unsigned count = c >= 0xf0 ? 3 : (c >= 0xe0 ? 2 : 1);
            if (!quoted || c < 0xc2 || c > 0xf4 || length - i <= count) return false;
            unsigned char next = (unsigned char)bytes[i+1];
            if ((c == 0xe0 && next < 0xa0) || (c == 0xed && next >= 0xa0) ||
                (c == 0xf0 && next < 0x90) || (c == 0xf4 && next >= 0x90)) return false;
            while (count-- > 0)
                if (((unsigned char)bytes[++i] & 0xc0) != 0x80) return false;
        } else if (c < 0x20) {
            if (quoted || !whitespace((char)c)) return false;
        } else if (!quoted && digit((char)c)) {
            if (c == '0' && i + 1 < length && digit(bytes[i+1])) return false;
            while (i + 1 < length && digit(bytes[i+1])) ++i;
            if (i + 1 < length && !whitespace(bytes[i+1]) &&
                bytes[i+1] != ',' && bytes[i+1] != '}' && bytes[i+1] != ']') return false;
        } else if (!quoted) {
            if (c == '-' || c == '+' || c == '.') return false;
            if ((c == '{' || c == '[') && ++depth > 32) return false;
            if (c == '}' || c == ']') {
                if (!depth) return false;
                --depth;
            }
        }
    }
    return !quoted && depth == 0;
}

static bool valid_keys(const cJSON *value) {
    const cJSON *child;
    if (cJSON_IsObject(value) && cJSON_GetArraySize(value) > 32) return false;
    cJSON_ArrayForEach(child, value) {
        if (cJSON_IsObject(value)) {
            for (const cJSON *previous = value->child; previous != child; previous = previous->next)
                if (strcmp(previous->string, child->string) == 0) return false;
        }
        if (!valid_keys(child)) return false;
    }
    return true;
}

cJSON *lese_wire_parse_object(const char *bytes, size_t length) {
    if (!bytes || !length || length > 512 * 1024 || !valid_lexemes(bytes, length)) return NULL;
    const char *end;
    cJSON *object = cJSON_ParseWithLengthOpts(bytes, length, &end, 0);
    if (!object) return NULL;
    while (end < bytes + length && whitespace(*end)) ++end;
    if (end != bytes + length || !cJSON_IsObject(object) || !valid_keys(object)) {
        cJSON_Delete(object);
        return NULL;
    }
    return object;
}

bool lese_wire_parse_u64(const char *text, size_t length, uint64_t *result) {
    if (!text || !result || !length || length > 20 || (text[0] == '0' && length != 1)) return false;
    uint64_t value = 0;
    for (size_t i = 0; i < length; ++i) {
        if (!digit(text[i])) return false;
        unsigned next = (unsigned)(text[i] - '0');
        if (value > (UINT64_MAX - next) / 10) return false;
        value = value * 10 + next;
    }
    *result = value;
    return true;
}

size_t lese_wire_format_u64(uint64_t value, char buffer[LESE_WIRE_U64_CAPACITY]) {
    return (size_t)snprintf(buffer, LESE_WIRE_U64_CAPACITY, "%" PRIu64, value);
}
