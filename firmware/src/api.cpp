#include "api.h"
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <esp_random.h>
#include "config.h"
#include "rtc_time.h"
#include "ca_certs.h"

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

// One long-lived connection per scheme, kept open between requests (keep-alive): a new HTTPS
// handshake costs the ESP32 about 0.8 s. The HTTPClients are static too: HTTPClient's
// destructor calls stop() on its network client, so a local HTTPClient closed the connection
// after every request. Declared clients first, so they outlive the HTTPClients that use them.
// Only the main loop calls request(), so sharing them is safe.
static WiFiClient plain;
static WiFiClientSecure secure;
static HTTPClient httpPlain;
static HTTPClient httpSecure;
static bool secureReady = false;

// Certificate dates cannot be checked without a clock (first boot with a flat RTC battery).
// Ask the server for the time over an unchecked connection WITHOUT the device key: every
// reply, even a 401, carries server_time. Nothing secret is sent.
static void clockFromServer() {
  Serial.println("[API] clock not set: asking the server for the time (no key sent)");
  WiFiClientSecure tmp;  // declared before HTTPClient, see above
  tmp.setInsecure();
  HTTPClient h;
  if (!h.begin(tmp, String(SERVER_URL) + "/api/device/config")) return;
  h.setConnectTimeout(HTTP_CONNECT_MS);
  h.setTimeout(HTTP_TIMEOUT_MS);
  if (h.GET() > 0) noteServerTime(h.getString());
  h.end();
}

static Resp request(const char* method, const char* path, const String* json) {
  Resp r;
  if (!wifiUp()) {
    r.status = -100;
    return r;
  }
  const String url = String(SERVER_URL) + path;
  const bool tls = url.startsWith("https://");
  HTTPClient& http = tls ? httpSecure : httpPlain;
  bool started;
  if (tls) {
    if (!rtc_time::valid()) clockFromServer();
    if (!rtc_time::valid()) {
      r.status = -102;  // still no clock: do not send the key unchecked
      return r;
    }
    if (!secureReady) {
      secure.setCACert(SERVER_ROOT_CA);  // the server must prove who it is (ca_certs.h)
      secureReady = true;
    }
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
  http.setReuse(true);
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
  if (r.status <= 0) {
    // drop a dead keep-alive connection so the next request starts clean
    plain.stop();
    secure.stop();
  }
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
