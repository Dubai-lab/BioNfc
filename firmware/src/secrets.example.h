// secrets.example.h - copy to secrets.h and fill in. secrets.h is never committed.
#pragma once

// 2.4 GHz network only: the ESP32 cannot join a 5 GHz network.
#define WIFI_SSID     "your-2.4GHz-network"
#define WIFI_PASSWORD "your-wifi-password"

// The PC running `npm run dev` (its LAN address, not localhost), or the deployed site.
#define SERVER_URL    "http://192.168.1.83:3000"

// From the website: Admin > Rooms & Devices > Add device (shown once).
#define DEVICE_KEY    "PASTE_DEVICE_KEY_HERE"
