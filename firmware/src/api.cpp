#include "api.h"
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <esp_random.h>
#include "config.h"
#include "rtc_time.h"

namespace api {

void begin() {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.setHostname(DEVICE_HOSTNAME);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

bool wifiUp() { return WiFi.status() == WL_CONNECTED; }
int rssi() { return wifiUp() ? WiFi.RSSI() : 0; }
String ip() { return wifiUp() ? WiFi.localIP().toString() : String("-"); }

// Every response carries server_time: keep the DS3231 in step with it.
static void noteServerTime(const String& body) {
  const int i = body.indexOf("\"server_time\":\"");
  if (i < 0) return;
  const int s = i + 15;
  const int e = body.indexOf('"', s);
  if (e > s) rtc_time::syncFromIso(body.substring(s, e).c_str());
}

static Resp request(const char* method, const char* path, const String* json) {
  Resp r;
  if (!wifiUp()) {
    r.status = -100;
    return r;
  }
  const String url = String(SERVER_URL) + path;
  // The clients must be declared BEFORE HTTPClient: locals are destroyed in reverse order,
  // and HTTPClient's destructor still uses its client (crash on an unreachable server).
  WiFiClient plain;
  WiFiClientSecure secure;
  HTTPClient http;
  bool started;
  if (url.startsWith("https://")) {
#if defined(SERVER_ROOT_CA)
    secure.setCACert(SERVER_ROOT_CA);
#else
    secure.setInsecure();  // development only: add SERVER_ROOT_CA to secrets.h for a real deployment
#endif
    started = http.begin(secure, url);
  } else {
    started = http.begin(plain, url);
  }
  if (!started) {
    r.status = -101;
    return r;
  }
  http.setConnectTimeout(HTTP_CONNECT_MS);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.setReuse(false);
  http.addHeader("X-Device-Key", DEVICE_KEY);
  http.addHeader("Accept", "application/json");
  const uint32_t t0 = millis();
  if (json) {
    http.addHeader("Content-Type", "application/json");
    r.status = http.sendRequest(method, *json);
  } else {
    r.status = http.sendRequest(method);
  }
  if (r.status > 0) r.body = http.getString();
  http.end();
  Serial.printf("[API] %s %s -> %d (%lu ms)\n", method, path, r.status, (unsigned long)(millis() - t0));
  if (r.status > 0) noteServerTime(r.body);
  return r;
}

Resp get(const char* path) { return request("GET", path, nullptr); }
Resp post(const char* path, const String& json) { return request("POST", path, &json); }

String uuid4() {
  uint8_t b[16];
  for (int i = 0; i < 16; i += 4) {
    const uint32_t x = esp_random();
    memcpy(b + i, &x, 4);
  }
  b[6] = (b[6] & 0x0F) | 0x40;  // version 4
  b[8] = (b[8] & 0x3F) | 0x80;  // RFC 4122 variant
  char s[37];
  snprintf(s, sizeof s, "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x", b[0], b[1], b[2], b[3],
           b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
  return s;
}

uint32_t randomBelow(uint32_t n) {
  const uint32_t limit = UINT32_MAX - (UINT32_MAX % n);  // reject the biased tail
  uint32_t x;
  do x = esp_random();
  while (x >= limit);
  return x % n;
}

}  // namespace api
