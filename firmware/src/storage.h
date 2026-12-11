// storage.h - files for offline mode: /config.json (last GET /config), /queue.jsonl
// (offline events, one JSON per line, oldest first) and /offline.json (offline state).
// Uses the SD card when present, otherwise the ESP32's internal flash (LittleFS).
#pragma once
#include <Arduino.h>
#include <vector>

namespace storage {

enum class Medium { None, SD, Flash };

bool begin();
Medium medium();
const char* mediumName();     // "SD", "flash", "none"
int sdFreeMb();               // -1 when not on SD

bool writeFile(const char* path, const String& data);
bool readFile(const char* path, String& out);
void removeFile(const char* path);

bool queueAppend(const String& jsonLine);
int queueLength();
void queuePeek(int max, std::vector<String>& lines);
bool queueRemove(const std::vector<String>& eventIds);
String eventIdOf(const String& line);

}  // namespace storage
