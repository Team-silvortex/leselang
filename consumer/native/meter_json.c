#include "meter_json.h"
#include <leselang/operations_wire.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void require(bool condition, const char *message) {
    if (!condition) {
        fprintf(stderr, "native meter: %s\n", message);
        exit(EXIT_FAILURE);
    }
}

cJSON *parse_json(const char *bytes, size_t length) {
    cJSON *value = lese_wire_parse_object(bytes, length);
    require(value != NULL, "invalid worker JSON object");
    return value;
}

cJSON *read_fixture(const char *directory, const char *file) {
    size_t size = strlen(directory) + strlen(file) + 2;
    char *path = malloc(size);
    require(path != NULL, "allocation failed");
    snprintf(path, size, "%s/%s", directory, file);
    FILE *input = fopen(path, "rb");
    free(path);
    require(input != NULL, "cannot open fixture");
    size_t limit = 128 * 1024;
    char *data = malloc(limit + 1);
    require(data != NULL, "allocation failed");
    size_t length = fread(data, 1, limit + 1, input);
    require(!ferror(input) && length <= limit, "fixture read error or oversized fixture");
    fclose(input);
    data[length] = 0;
    cJSON *root = parse_json(data, length);
    free(data);
    return root;
}

cJSON *read_frame(size_t *length) {
    const size_t limit = 512 * 1024;
    char *bytes = malloc(limit + 1);
    require(bytes != NULL, "allocation failed");
    *length = 0;
    for (;;) {
        int c = getc(stdin);
        require(c != EOF, "worker closed without a complete frame");
        require(*length + 1 <= limit, "oversized worker frame");
        if (c == '\n') break;
        bytes[(*length)++] = (char)c;
    }
    bytes[*length] = 0;
    cJSON *frame = parse_json(bytes, *length);
    free(bytes);
    return frame;
}

void send_frame(cJSON *object, size_t max_bytes) {
    char *bytes = cJSON_PrintUnformatted(object);
    require(bytes && strlen(bytes) + 1 <= max_bytes, "oversized outbound frame");
    require(puts(bytes) >= 0 && fflush(stdout) == 0, "worker pipe closed");
    cJSON_free(bytes);
    cJSON_Delete(object);
}

cJSON *field(const cJSON *object, const char *key) {
    cJSON *item = cJSON_GetObjectItemCaseSensitive(object, key);
    require(item != NULL, key);
    return item;
}

const char *string_field(const cJSON *object, const char *key) {
    const char *text = cJSON_GetStringValue(field(object, key));
    require(text != NULL, key);
    return text;
}

unsigned number_field(const cJSON *object, const char *key, unsigned maximum) {
    const cJSON *item = field(object, key);
    require(cJSON_IsNumber(item) && item->valuedouble >= 0 && item->valuedouble <= maximum, key);
    return (unsigned)item->valuedouble;
}

uint64_t decimal(const char *text) {
    uint64_t result;
    require(lese_wire_parse_u64(text, strlen(text), &result), "invalid decimal u64");
    return result;
}

void put(cJSON *object, const char *key, cJSON *item) {
    require(object && item && cJSON_AddItemToObject(object, key, item), "could not build frame");
}
