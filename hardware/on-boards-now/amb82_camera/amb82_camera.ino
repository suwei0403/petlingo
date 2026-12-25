// PetLingo camera for Realtek AMB82-MINI: live video over Wi-Fi, short messages to the Uno by wire.
// The USB cable is only needed for power (and for uploading).
//
// Wi-Fi name and password: wifi_secret.h, in this folder. Keep that file private.
//
//   http://<address>/stream     live video (multipart JPEG)
//   http://<address>/photo.jpg  one picture
//   http://<address>/           "PETLINGO-CAM", so live.html can recognise the camera
//
// Bluetooth LE, name PetLingo-CAM: one characteristic holds "<address|none> <signal in dBm>".
// live.html reads it to find the camera without anyone typing an address.
//
// Wire to the Uno: camera pin 21 (Serial1 TX, 3.3 V) -> Uno D10 signal, camera GND -> Uno G.
// Never connect the Uno's 5 V to a camera pin.
// Every 2 seconds, 9600 baud: CAM ip=<address|none> fps=<n>*<checksum>
//
// To upload: hold UART DOWNLOAD, press and release RESET, release UART DOWNLOAD.
// After the upload, press RESET alone to start the program.

#include <WiFi.h>
#include "BLEDevice.h"    // before the lwIP headers, which redefine connect()
#include "VideoStream.h"
#include "wifi_conf.h"
#include "lwip_netconf.h"
#include "lwip/sockets.h"
#include "wifi_secret.h"

#define CHANNEL 0

struct Hotspot { int channel; rtw_security_t security; int signal; };

VideoSetting config(VIDEO_VGA, CAM_FPS, VIDEO_JPEG, 1);
int listener = -1;
uint32_t lastMessage = 0, framesSince = 0;

BLEService bleService("7a1c0001-5e2d-4b6f-9c3a-8f0e5d2b7a10");
BLECharacteristic bleAddress("7a1c0002-5e2d-4b6f-9c3a-8f0e5d2b7a10");
volatile bool bleNotify = false;

const char CORS[] = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Private-Network: true\r\nCache-Control: no-store\r\n";

// ---- Bluetooth: tells live.html the Wi-Fi address ----
void onNotifyChange(BLECharacteristic *, uint8_t, uint16_t cccd) { bleNotify = cccd & GATT_CLIENT_CHAR_CONFIG_NOTIFY; }

void startBluetooth()
{
    BLEAdvertData adv, scan;
    adv.addFlags(GAP_ADTYPE_FLAGS_GENERAL | GAP_ADTYPE_FLAGS_BREDR_NOT_SUPPORTED);
    adv.addCompleteName("PetLingo-CAM");
    scan.addCompleteServices(bleService.getUUID());
    bleAddress.setReadProperty(true);
    bleAddress.setReadPermissions(GATT_PERM_READ);
    bleAddress.setNotifyProperty(true);
    bleAddress.setCCCDCallback(onNotifyChange);
    bleAddress.setBufferLen(24);
    bleAddress.writeString("none 0");
    bleService.addCharacteristic(bleAddress);
    BLE.init();
    BLE.setDeviceName("PetLingo-CAM");
    BLE.configAdvert()->setAdvData(adv);
    BLE.configAdvert()->setScanRspData(scan);
    BLE.configServer(1);
    BLE.addService(bleService);
    BLE.beginPeripheral();
}

// ---- Messages to the Uno, copied to USB for debugging ----
void sendMessage()
{
    char text[64], ble[24] = "none 0";    // at most 20 characters, one Bluetooth packet
    uint32_t now = millis();
    unsigned fps = now > lastMessage ? (framesSince * 1000 + 500) / (now - lastMessage) : 0;
    if (WiFi.status() == WL_CONNECTED) {
        IPAddress ip = WiFi.localIP();
        snprintf(text, sizeof(text), "CAM ip=%u.%u.%u.%u fps=%u", ip[0], ip[1], ip[2], ip[3], fps);
        snprintf(ble, sizeof(ble), "%u.%u.%u.%u %d", ip[0], ip[1], ip[2], ip[3], (int)WiFi.RSSI());
    } else {
        snprintf(text, sizeof(text), "CAM ip=none fps=0");
    }
    uint8_t sum = 0;
    for (char *p = text; *p; p++) sum ^= (uint8_t)*p;
    char out[72];
    snprintf(out, sizeof(out), "%s*%02X\n", text, sum);
    Serial1.print(out);
    Serial.print(out);
    bleAddress.writeString(ble);
    if (!BLE.connected(0)) bleNotify = false;
    if (bleNotify) bleAddress.notify(0);
    Serial.print("BLE "); Serial.print(ble); Serial.println(bleNotify ? " watched" : "");
    lastMessage = now;
    framesSince = 0;
}

void messageIfDue()
{
    if (millis() - lastMessage >= 2000) sendMessage();
}

// ---- Wi-Fi ----
bool findHotspot(const char *ssid, Hotspot *found)
{
    static char records[64 * sizeof(rtw_scan_result_t)];
    rtw_scan_param_t scan;
    memset(&scan, 0, sizeof(scan));
    scan.ssid = (char *)ssid;    // asks for this name, on every channel
    if (wifi_scan_networks(&scan, 1) < 0) { Serial.println("WIFI scan failed"); return false; }
    unsigned int count = 64;
    memset(records, 0, sizeof(records));
    if (wifi_get_scan_records(&count, records) < 0) { Serial.println("WIFI scan records failed"); return false; }
    rtw_scan_result_t *ap = (rtw_scan_result_t *)records;
    bool ok = false;
    size_t len = strlen(ssid);
    for (unsigned int i = 0; i < count && i < 64; i++) {
        if (ap[i].SSID.len != len || memcmp(ap[i].SSID.val, ssid, len) != 0) continue;
        if (ok && ap[i].signal_strength <= found->signal) continue;
        ok = true;
        found->channel = ap[i].channel;
        found->security = ap[i].security;
        found->signal = ap[i].signal_strength;
    }
    char line[96];
    if (ok) snprintf(line, sizeof(line), "WIFI scan: %u networks, hotspot on channel %d, %d dBm, security 0x%lx", count, found->channel, found->signal, (unsigned long)found->security);
    else snprintf(line, sizeof(line), "WIFI scan: %u networks, hotspot not found", count);
    Serial.println(line);
    return ok;
}

bool connectWpa3(char *ssid, char *pass)    // WiFi.begin() only knows WPA2
{
    rtw_network_info_t net;
    memset(&net, 0, sizeof(net));
    net.ssid.len = strlen(ssid);
    memcpy(net.ssid.val, ssid, net.ssid.len);
    net.security_type = RTW_SECURITY_WPA3_AES_PSK;
    net.password = (unsigned char *)pass;
    net.password_len = strlen(pass);
    int result = wifi_connect(&net, 1);
    Serial.print("WIFI WPA3 result "); Serial.println(result);
    if (result != RTW_SUCCESS) return false;
    return LwIP_DHCP(0, DHCP_START) == DHCP_ADDRESS_ASSIGNED;
}

void connectWifi()
{
    static char ssid[] = WIFI_SSID;
    static char pass[] = WIFI_PASSWORD;
    for (int round = 1; WiFi.status() != WL_CONNECTED; round++) {
        uint32_t start = millis();
        Serial.println("WIFI trying WPA2");
        if (WiFi.begin(ssid, pass) == WL_CONNECTED) break;
        Serial.print("WIFI WPA2 failed after ms "); Serial.println(millis() - start);
        sendMessage();
        delay(2000);    // starting the next try too early makes it fail
        start = millis();
        Serial.println("WIFI trying WPA3");
        if (connectWpa3(ssid, pass)) break;
        Serial.print("WIFI WPA3 failed after ms "); Serial.println(millis() - start);
        sendMessage();
        delay(3000);
        if (round % 3 == 0) {    // tells whether the hotspot is heard at all, and how well
            wifi_disconnect();
            delay(1000);
            Hotspot found;
            findHotspot(ssid, &found);
        }
    }
    WiFi.disablePowerSave();    // steadier video
    Serial.print("WIFI connected, signal "); Serial.println((int)WiFi.RSSI());
}
// ---- Web server ----
bool sendAll(int s, const void *data, size_t len)
{
    const uint8_t *p = (const uint8_t *)data;
    while (len > 0) {
        int n = lwip_send(s, p, len > 8192 ? 8192 : len, 0);
        if (n <= 0) return false;
        p += n;
        len -= n;
    }
    return true;
}

bool sendText(int s, const char *text) { return sendAll(s, text, strlen(text)); }

bool sendPicture(int s, const char *before)    // "before" is printed ahead of the length and the picture
{
    uint32_t addr = 0, len = 0;
    char head[96];
    Camera.getImage(CHANNEL, &addr, &len);
    snprintf(head, sizeof(head), "Content-Type: image/jpeg\r\nContent-Length: %lu\r\n\r\n", (unsigned long)len);
    framesSince++;
    return sendText(s, before) && sendText(s, head) && sendAll(s, (const void *)addr, len);
}

void serve(int s)
{
    struct timeval limit = {3, 0};
    lwip_setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof(limit));
    lwip_setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, &limit, sizeof(limit));

    char req[1024];
    int got = 0;
    while (got < (int)sizeof(req) - 1) {
        int n = lwip_recv(s, req + got, sizeof(req) - 1 - got, 0);
        if (n <= 0) return;
        got += n;
        req[got] = 0;
        if (strstr(req, "\r\n\r\n")) break;
    }

    if (strncmp(req, "OPTIONS ", 8) == 0) {
        sendText(s, "HTTP/1.1 204 No Content\r\nConnection: close\r\n");
        sendText(s, CORS);
        sendText(s, "\r\n");
    } else if (strncmp(req, "GET /stream", 11) == 0) {
        bool ok = sendText(s, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n")
                  && sendText(s, CORS) && sendText(s, "\r\n");
        while (ok && WiFi.status() == WL_CONNECTED) {
            ok = sendPicture(s, "--frame\r\n") && sendText(s, "\r\n");
            messageIfDue();
        }
    } else if (strncmp(req, "GET /photo.jpg", 14) == 0) {
        if (sendText(s, "HTTP/1.1 200 OK\r\nConnection: close\r\n") && sendText(s, CORS)) sendPicture(s, "");
    } else if (strncmp(req, "GET / ", 6) == 0) {
        sendText(s, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: text/plain\r\n");
        sendText(s, CORS);
        sendText(s, "\r\nPETLINGO-CAM\n");
    } else {
        sendText(s, "HTTP/1.1 404 Not Found\r\nConnection: close\r\n");
        sendText(s, CORS);
        sendText(s, "Content-Type: text/plain\r\n\r\nPETLINGO-CAM: /stream /photo.jpg\n");
    }
}

void openListener()
{
    listener = lwip_socket(AF_INET, SOCK_STREAM, 0);
    int yes = 1;
    lwip_setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    struct timeval limit = {0, 500000};    // so that messages keep going out while nobody watches
    lwip_setsockopt(listener, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof(limit));
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(80);
    addr.sin_addr.s_addr = INADDR_ANY;
    if (lwip_bind(listener, (struct sockaddr *)&addr, sizeof(addr)) != 0 || lwip_listen(listener, 2) != 0) {
        Serial.println("HTTP listen failed");
    }
}

void setup()
{
    Serial.begin(115200);
    Serial1.begin(9600);
    config.setJpegQuality(5);
    Camera.configVideoChannel(CHANNEL, config);
    Camera.videoInit();
    Camera.channelBegin(CHANNEL);
    startBluetooth();    // also starts the Wi-Fi driver
    connectWifi();
    openListener();
    sendMessage();
}

void loop()
{
    if (WiFi.status() != WL_CONNECTED) connectWifi();
    int s = lwip_accept(listener, NULL, NULL);
    if (s >= 0) {
        serve(s);
        lwip_close(s);
    }
    messageIfDue();
}
