// rfid.h - RC522 card reader on SPI #1 (VSPI). UIDs are uppercase hex, e.g. "A1B2C3D4".
#pragma once
#include <Arduino.h>

namespace rfid {

bool begin();          // false = the chip does not answer
bool present();
uint8_t version();     // 0x91/0x92 genuine, 0x88/0x12 clones, 0x00/0xFF = no answer
String poll();         // "" when no new card; the same card is reported again only after 2 s
void forgetLast();     // report the next tap even if it is the same card (READ_CARD, tests)

}  // namespace rfid
