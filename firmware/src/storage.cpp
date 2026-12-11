#include "storage.h"
#include <SPI.h>
#include <SD.h>
#include <LittleFS.h>
#include "config.h"

namespace storage {

static SPIClass sdSPI(HSPI);  // separate bus: the SD card cannot block the RFID reader
static Medium med = Medium::None;
static int qLen = -1;         // cached line count
static const char* QUEUE = "/queue.jsonl";

static fs::FS* fsys() {
  if (med == Medium::SD) return &SD;
  if (med == Medium::Flash) return &LittleFS;
  return nullptr;
}

bool begin() {
  sdSPI.begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);
  if (SD.begin(PIN_SD_CS, sdSPI, SD_SPI_HZ) && SD.cardType() != CARD_NONE) {
    med = Medium::SD;
  } else {
    SD.end();
    med = LittleFS.begin(true) ? Medium::Flash : Medium::None;  // format the flash area once if needed
  }
  qLen = -1;
  return med != Medium::None;
}

Medium medium() { return med; }
const char* mediumName() { return med == Medium::SD ? "SD" : med == Medium::Flash ? "flash" : "none"; }

int sdFreeMb() {
  if (med != Medium::SD) return -1;
  return (int)((SD.totalBytes() - SD.usedBytes()) / (1024ULL * 1024ULL));
}

bool writeFile(const char* path, const String& data) {
  fs::FS* f = fsys();
  if (!f) return false;
  const String tmp = String(path) + ".tmp";
  File w = f->open(tmp, FILE_WRITE);
  if (!w) return false;
  const bool okw = w.print(data) == data.length();
  w.close();
  if (!okw) return false;
  f->remove(path);
  return f->rename(tmp, path);
}

bool readFile(const char* path, String& out) {
  fs::FS* f = fsys();
  if (!f || !f->exists(path)) return false;
  File r = f->open(path, FILE_READ);
  if (!r) return false;
  out = r.readString();
  r.close();
  return true;
}

void removeFile(const char* path) {
  fs::FS* f = fsys();
  if (f && f->exists(path)) f->remove(path);
}

String eventIdOf(const String& line) {
  const int i = line.indexOf("\"event_id\":\"");
  if (i < 0) return String();
  const int s = i + 12;
  const int e = line.indexOf('"', s);
  return e > s ? line.substring(s, e) : String();
}

bool queueAppend(const String& jsonLine) {
  fs::FS* f = fsys();
  if (!f) return false;
  File w = f->open(QUEUE, FILE_APPEND);
  if (!w) return false;
  const bool okw = w.println(jsonLine) > 0;
  w.close();
  if (okw && qLen >= 0) qLen++;
  return okw;
}

int queueLength() {
  if (qLen >= 0) return qLen;
  fs::FS* f = fsys();
  int n = 0;
  if (f && f->exists(QUEUE)) {
    File r = f->open(QUEUE, FILE_READ);
    while (r && r.available()) {
      String l = r.readStringUntil('\n');
      l.trim();
      if (l.length()) n++;
    }
    if (r) r.close();
  }
  qLen = n;
  return n;
}

void queuePeek(int max, std::vector<String>& lines) {
  lines.clear();
  fs::FS* f = fsys();
  if (!f || !f->exists(QUEUE)) return;
  File r = f->open(QUEUE, FILE_READ);
  while (r && r.available() && (int)lines.size() < max) {
    String l = r.readStringUntil('\n');
    l.trim();
    if (l.length()) lines.push_back(l);
  }
  if (r) r.close();
}

// Rewrites the queue without the confirmed events (the queue is small, so this is cheap).
bool queueRemove(const std::vector<String>& ids) {
  fs::FS* f = fsys();
  if (!f || ids.empty() || !f->exists(QUEUE)) return true;
  const String tmp = String(QUEUE) + ".tmp";
  File r = f->open(QUEUE, FILE_READ);
  File w = f->open(tmp, FILE_WRITE);
  if (!r || !w) {
    if (r) r.close();
    if (w) w.close();
    return false;
  }
  int kept = 0;
  while (r.available()) {
    String l = r.readStringUntil('\n');
    l.trim();
    if (!l.length()) continue;
    const String id = eventIdOf(l);
    bool drop = false;
    for (const auto& x : ids)
      if (x == id) drop = true;
    if (!drop) {
      w.println(l);
      kept++;
    }
  }
  r.close();
  w.close();
  f->remove(QUEUE);
  f->rename(tmp, QUEUE);
  qLen = kept;
  return true;
}

}  // namespace storage
