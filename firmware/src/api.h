// api.h - HTTP(S) client for the device API (docs/DEVICE_API.md).
// Every request carries X-Device-Key. The key is never printed.
#pragma once
#include <Arduino.h>

namespace api {

struct Resp {
  int status = 0;          // HTTP status, or < 0 when the server could not be reached
  String body;
  bool reached() const { return status > 0; }
  bool ok() const { return status >= 200 && status < 300; }
  bool serverDown() const { return status <= 0 || status >= 500; }
};

void begin();              // starts Wi-Fi (non-blocking; it reconnects by itself)
bool wifiUp();
int rssi();
String ip();
Resp get(const char* path);
Resp post(const char* path, const String& json);
String uuid4();            // RFC 4122 version 4, from the hardware random generator
uint32_t randomBelow(uint32_t n);  // unbiased, for the random verification draw

}  // namespace api
