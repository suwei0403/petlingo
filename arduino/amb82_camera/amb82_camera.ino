// PetLingo camera for Realtek AMB82-MINI: live video over Wi-Fi for up to three viewers.
// The USB cable is only needed for power (and for uploading).
//
// Wi-Fi name and password: wifi_secret.h, in this folder. Keep that file private.
//
//   http://<address>/stream     live video (multipart JPEG)
//   http://<address>/photo.jpg  one picture
//   http://<address>/status     JSON: name, pictures per second, viewers, signal
//   http://<address>/           "PETLINGO-CAM", so the page and the Raspberry Pi can recognise the camera
//
// Bluetooth LE, name PetLingo-CAM: one characteristic holds "<address|none> <signal in dBm>".
// The page and the Raspberry Pi can read it to find the camera without anyone typing an address.
// A second characteristic takes a new Wi-Fi network, so moving house or going to a show needs no
// upload: write "S<name>", "P<password>", then "G". Only accepted while the camera is offline. It is
// kept in flash, and the camera tries it and the network in wifi_secret.h in turn.
// The blue LED is on while Wi-Fi is connected. The board needs its external antenna.
//
// To upload: hold UART DOWNLOAD, press and release RESET, release UART DOWNLOAD.
// After the upload, press RESET alone to start the program.

#include <WiFi.h>
#include "BLEDevice.h"    // before the lwIP headers, which redefine connect()
#include "VideoStream.h"
#include <FlashMemory.h>
#include "wifi_conf.h"
#include "lwip_netconf.h"
#include "lwip/sockets.h"
#undef read     // lwIP macros that would break FlashMemory.read() and write()
#undef write
#include "wifi_secret.h"

#define CHANNEL 0

struct Network { uint32_t magic; char ssid[33]; char pass[65]; };
const uint32_t NETWORK_MAGIC = 0x504C5746;
Network saved, incoming;
volatile bool newNetwork = false, online = false;

struct Hotspot { int channel; rtw_security_t security; int signal; };

VideoSetting config(VIDEO_VGA, CAM_FPS, VIDEO_JPEG, 1);
int listener = -1;
#define MAX_VIEWERS 3
int viewers[MAX_VIEWERS] = {-1, -1, -1};
uint32_t lastMessage = 0, framesSince = 0;
unsigned fps = 0;

BLEService bleService("7a1c0001-5e2d-4b6f-9c3a-8f0e5d2b7a10");
BLECharacteristic bleAddress("7a1c0002-5e2d-4b6f-9c3a-8f0e5d2b7a10");
BLECharacteristic bleNetwork("7a1c0003-5e2d-4b6f-9c3a-8f0e5d2b7a10");
volatile bool bleNotify = false;

const char CORS[] = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Private-Network: true\r\nCache-Control: no-store\r\n";

// ---- Bluetooth: tells live.html the Wi-Fi address ----
void onNotifyChange(BLECharacteristic *, uint8_t, uint16_t cccd) { bleNotify = cccd & GATT_CLIENT_CHAR_CONFIG_NOTIFY; }

void onNetworkWrite(BLECharacteristic *chr, uint8_t)    // runs in the Bluetooth task: only takes notes
{
    char text[72];
    memset(text, 0, sizeof(text));
    uint16_t len = chr->getDataLen();
    if (online || newNetwork || len < 1 || len > 65) return;
    chr->getData((uint8_t *)text, len);
    if (text[0] == 'S' && len <= 33) strcpy(incoming.ssid, text + 1);
    else if (text[0] == 'P') strcpy(incoming.pass, text + 1);
    else if (text[0] == 'G' && incoming.ssid[0]) newNetwork = true;
}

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
    bleNetwork.setWriteProperty(true);
    bleNetwork.setWritePermissions(GATT_PERM_WRITE);
    bleNetwork.setWriteCallback(onNetworkWrite);
    bleNetwork.setBufferLen(72);
    bleService.addCharacteristic(bleAddress);
    bleService.addCharacteristic(bleNetwork);
    BLE.init();
    BLE.setDeviceName("PetLingo-CAM");
    BLE.configAdvert()->setAdvData(adv);
    BLE.configAdvert()->setScanRspData(scan);
    BLE.configServer(1);
    BLE.addService(bleService);
    BLE.beginPeripheral();
}

// ---- State, every 2 seconds: Bluetooth, and USB for debugging ----
void sendMessage()
{
    char text[64], ble[24] = "none 0";    // at most 20 characters, one Bluetooth packet
    uint32_t now = millis();
    fps = now > lastMessage ? (framesSince * 1000 + 500) / (now - lastMessage) : 0;
    if (WiFi.status() == WL_CONNECTED) {
        IPAddress ip = WiFi.localIP();
        snprintf(text, sizeof(text), "CAM ip=%u.%u.%u.%u fps=%u", ip[0], ip[1], ip[2], ip[3], fps);
        snprintf(ble, sizeof(ble), "%u.%u.%u.%u %d", ip[0], ip[1], ip[2], ip[3], (int)WiFi.RSSI());
    } else {
        snprintf(text, sizeof(text), "CAM ip=none fps=0");
    }
    Serial.println(text);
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

void loadNetwork()
{
    FlashMemory.begin(FLASH_MEMORY_APP_BASE, 0x1000);
    FlashMemory.read();
    memcpy(&saved, FlashMemory.buf, sizeof(saved));
    if (saved.magic != NETWORK_MAGIC) memset(&saved, 0, sizeof(saved));
    saved.ssid[32] = saved.pass[64] = 0;
}

bool takeNewNetwork()    // one that arrived over Bluetooth
{
    if (!newNetwork) return false;
    saved = incoming;
    saved.magic = NETWORK_MAGIC;
    memcpy(FlashMemory.buf, &saved, sizeof(saved));
    FlashMemory.write();
    memset(&incoming, 0, sizeof(incoming));
    newNetwork = false;
    Serial.println("WIFI new network saved");
    return true;
}

void connectWifi()
{
    static char builtinSsid[] = WIFI_SSID;
    static char builtinPass[] = WIFI_PASSWORD;
    online = false;
    digitalWrite(LED_BUILTIN, LOW);
    for (int round = 1; WiFi.status() != WL_CONNECTED; round++) {
        if (takeNewNetwork()) round = 1;
        bool useSaved = saved.ssid[0] && (round % 2 == 1 || !builtinSsid[0]);
        char *ssid = useSaved ? saved.ssid : builtinSsid;
        char *pass = useSaved ? saved.pass : builtinPass;
        Serial.println(useSaved ? "WIFI network from Bluetooth" : "WIFI built-in network");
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
    online = true;
    digitalWrite(LED_BUILTIN, HIGH);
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

bool sendPicture(int s, const char *before, uint32_t addr, uint32_t len)
{
    char head[160];
    snprintf(head, sizeof(head), "%sContent-Type: image/jpeg\r\nContent-Length: %lu\r\n\r\n", before, (unsigned long)len);
    return sendText(s, head) && sendAll(s, (const void *)addr, len);
}

int viewerCount()
{
    int n = 0;
    for (int i = 0; i < MAX_VIEWERS; i++) if (viewers[i] >= 0) n++;
    return n;
}

bool sendReply(int s, const char *status, const char *type, const char *body)
{
    char head[96];
    snprintf(head, sizeof(head), "HTTP/1.1 %s\r\nConnection: close\r\nContent-Type: %s\r\n", status, type);
    return sendText(s, head) && sendText(s, CORS) && sendText(s, "\r\n") && sendText(s, body);
}

bool answer(int s)    // true: a new viewer, keep the connection open
{
    struct timeval limit = {1, 0};    // one slow device must not stop the video of the others for long
    lwip_setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof(limit));
    lwip_setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, &limit, sizeof(limit));

    char req[1024];
    int got = 0;
    while (got < (int)sizeof(req) - 1) {
        int n = lwip_recv(s, req + got, sizeof(req) - 1 - got, 0);
        if (n <= 0) return false;
        got += n;
        req[got] = 0;
        if (strstr(req, "\r\n\r\n")) break;
    }

    if (strncmp(req, "OPTIONS ", 8) == 0) {
        sendReply(s, "204 No Content", "text/plain", "");
    } else if (strncmp(req, "GET /stream", 11) == 0) {
        if (viewerCount() == MAX_VIEWERS) {
            sendReply(s, "503 Service Unavailable", "text/plain", "Three viewers already.\n");
            return false;
        }
        return sendText(s, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n")
               && sendText(s, CORS) && sendText(s, "\r\n");
    } else if (strncmp(req, "GET /photo.jpg", 14) == 0) {
        uint32_t addr = 0, len = 0;
        Camera.getImage(CHANNEL, &addr, &len);
        if (sendText(s, "HTTP/1.1 200 OK\r\nConnection: close\r\n") && sendText(s, CORS)) sendPicture(s, "", addr, len);
    } else if (strncmp(req, "GET /status", 11) == 0) {
        char body[128];
        snprintf(body, sizeof(body), "{\"name\":\"PETLINGO-CAM\",\"fps\":%u,\"viewers\":%d,\"signal\":%d}\n", fps, viewerCount(), (int)WiFi.RSSI());
        sendReply(s, "200 OK", "application/json", body);
    } else if (strncmp(req, "GET / ", 6) == 0) {
        sendReply(s, "200 OK", "text/plain", "PETLINGO-CAM\n");
    } else {
        sendReply(s, "404 Not Found", "text/plain", "PETLINGO-CAM: /stream /photo.jpg /status\n");
    }
    return false;
}

void acceptVisitor()
{
    fd_set ready;
    FD_ZERO(&ready);
    FD_SET(listener, &ready);
    struct timeval wait = {0, viewerCount() ? 0 : 200000};
    if (lwip_select(listener + 1, &ready, NULL, NULL, &wait) <= 0) return;
    int s = lwip_accept(listener, NULL, NULL);
    if (s < 0) return;
    if (answer(s)) {
        for (int i = 0; i < MAX_VIEWERS; i++) if (viewers[i] < 0) { viewers[i] = s; return; }
    }
    lwip_close(s);
}

void sendToViewers()
{
    if (viewerCount() == 0) return;
    uint32_t addr = 0, len = 0;
    Camera.getImage(CHANNEL, &addr, &len);
    framesSince++;
    for (int i = 0; i < MAX_VIEWERS; i++) {
        if (viewers[i] < 0) continue;
        if (sendPicture(viewers[i], "--frame\r\n", addr, len) && sendText(viewers[i], "\r\n")) continue;
        lwip_close(viewers[i]);
        viewers[i] = -1;
    }
}
void openListener()
{
    listener = lwip_socket(AF_INET, SOCK_STREAM, 0);
    int yes = 1;
    lwip_setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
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
    pinMode(LED_BUILTIN, OUTPUT);
    config.setJpegQuality(5);
    Camera.configVideoChannel(CHANNEL, config);
    Camera.videoInit();
    Camera.channelBegin(CHANNEL);
    loadNetwork();
    startBluetooth();    // also starts the Wi-Fi driver
    connectWifi();
    openListener();
    sendMessage();
}

void loop()
{
    if (WiFi.status() != WL_CONNECTED) {
        for (int i = 0; i < MAX_VIEWERS; i++) if (viewers[i] >= 0) { lwip_close(viewers[i]); viewers[i] = -1; }
        connectWifi();
    }
    acceptVisitor();
    sendToViewers();
    messageIfDue();
}
