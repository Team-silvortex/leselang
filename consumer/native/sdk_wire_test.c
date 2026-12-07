/* Built as both C11 and C++17 with only the SDK's public include path. */
#include <leselang/operations_wire.h>
#include <assert.h>
#include <stdio.h>
#include <string.h>

static void check_object_limits(void) {
    /* The root object counts as the first container. */
    char nested[80] = "{\"v\":";
    const size_t prefix = strlen(nested);
    for (size_t arrays = 31; arrays <= 32; ++arrays) {
        memset(nested + prefix, '[', arrays);
        memset(nested + prefix + arrays, ']', arrays);
        nested[prefix + 2 * arrays] = '}';
        cJSON *object = lese_wire_parse_object(nested, prefix + 2 * arrays + 1);
        assert((object != NULL) == (arrays == 31));
        cJSON_Delete(object);
    }

    static char padded[512 * 1024 + 1];
    memcpy(padded, "{}", 2);
    memset(padded + 2, ' ', sizeof(padded) - 2);
    cJSON *object = lese_wire_parse_object(padded, sizeof(padded) - 1);
    assert(object && cJSON_IsObject(object));
    cJSON_Delete(object);
    assert(!lese_wire_parse_object(padded, sizeof(padded)));
}

int main(void) {
    check_object_limits();
    /* A caller can use a byte slice without providing a trailing NUL. */
    const char request[] = {'{', '"', 'i', 'd', '"', ':', '7', '}'};
    cJSON *parsed = lese_wire_parse_object(request, sizeof(request));
    assert(parsed && cJSON_GetObjectItemCaseSensitive(parsed, "id")->valueint == 7);
    cJSON_Delete(parsed);
    const char escaped[] = "{\"name\":\"\\u8349\"}\r\n";
    parsed = lese_wire_parse_object(escaped, sizeof(escaped) - 1);
    assert(parsed && strcmp(cJSON_GetObjectItemCaseSensitive(parsed, "name")->valuestring,
                            "\xe8\x8d\x89") == 0);
    cJSON_Delete(parsed);

    const char *invalid[] = {"", "[]", "{} {}", "{\"a\":1.0}", "{\"a\":01}", "{\"a\":-0}",
                             "{\"a\":1,\"a\":2}", "{\"x\":{\"a\":1,\"\\u0061\":2}}",
                             "{\"name\":\"\\u0000\"}", "{\"name\":\"\xed\xa0\x82\"}"};
    for (size_t i = 0; i < sizeof(invalid) / sizeof(invalid[0]); ++i)
        assert(!lese_wire_parse_object(invalid[i], strlen(invalid[i])));
    const char hidden[] = "{}\0{}";
    assert(!lese_wire_parse_object(hidden, sizeof(hidden) - 1));
    assert(!lese_wire_parse_object(NULL, 0));

    char fields[512] = "{";
    size_t n = 1;
    for (unsigned i = 0; i < 33; ++i) {
        n += (size_t)snprintf(fields + n, sizeof(fields) - n, "\"key%u\":true,", i);
        fields[n - 1] = '}';
        parsed = lese_wire_parse_object(fields, n);
        assert((parsed != NULL) == (i < 32));
        cJSON_Delete(parsed);
        fields[n - 1] = ',';
    }

    uint64_t value = 4;
    const char *bad_numbers[] = {"", "-1", "+1", "01", "0.0", "18446744073709551616"};
    for (size_t i = 0; i < sizeof(bad_numbers) / sizeof(bad_numbers[0]); ++i) {
        assert(!lese_wire_parse_u64(bad_numbers[i], strlen(bad_numbers[i]), &value));
        assert(value == 4);
    }
    char encoded[LESE_WIRE_U64_CAPACITY];
    assert(lese_wire_format_u64(UINT64_MAX, encoded) == 20);
    assert(strcmp(encoded, "18446744073709551615") == 0);
    assert(lese_wire_parse_u64(encoded, strlen(encoded), &value) && value == UINT64_MAX);
    assert(lese_wire_format_u64(0, encoded) == 1 && strcmp(encoded, "0") == 0);
    return 0;
}
