# LeseLang operations wire codec for C and C++

Copy this directory into a host project to use the C11 source package. C11
and C++17 applications include `<leselang/operations_wire.h>` and link
against the same C object and cJSON library. These commands build a C++
application with the source package under `vendor/lese`.

```sh
cc -std=c11 -Ivendor/lese/include $(pkg-config --cflags libcjson) \
  -c vendor/lese/src/operations_wire.c -o operations_wire.o
c++ -std=c++17 -Ivendor/lese/include $(pkg-config --cflags libcjson) \
  app.cpp operations_wire.o $(pkg-config --libs libcjson) -o app
```

`lese_wire_parse_object(bytes, length)` reads a bounded worker JSON object
from a byte slice. A successful caller owns the cJSON tree and releases it
with `cJSON_Delete`. Rejection returns a null pointer. Metadata numbers
use cJSON's numeric representation. The caller checks field types, ranges
and frame-specific limits before dispatch.

Use `lese_wire_parse_u64` and `lese_wire_format_u64` for the protocol's
decimal-string integer values. They accept the full unsigned 64-bit
range. The application owns scope, grants, handlers, transport lifetime
and verification of committed effects.
