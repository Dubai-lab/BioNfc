// secrets.example.h - copy to secrets.h and fill in. secrets.h is never committed.
#pragma once

// 2.4 GHz network only: the ESP32 cannot join a 5 GHz network.
#define WIFI_SSID     "your-2.4GHz-network"
#define WIFI_PASSWORD "your-wifi-password"

// The deployed site (https://bio-nfc.vercel.app), or for local testing the PC running
// `npm run dev` by its LAN address (not localhost).
#define SERVER_URL    "http://192.168.1.83:3000"

// From the website: Admin > Rooms & Devices > Add device (shown once).
#define DEVICE_KEY    "PASTE_DEVICE_KEY_HERE"
