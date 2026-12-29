# ESP32 setup: building the configuration yourself

[← Back to the README](../README.md)

Most people do not need this. The
[browser installer](https://thotorp.github.io/homey-linak-bed-control/) flashes the board for
you. This is the advanced path: building the config yourself, with WiFi and a fixed IP baked in.

[`esphome/linak-bed-proxy.yaml`](../esphome/linak-bed-proxy.yaml) is the config
this app is developed against. It references three values that are deliberately
not in the file. Put them in `secrets.yaml`, next to the config; [`secrets.yaml.example`](../esphome/secrets.yaml.example) is there to copy:

```yaml
wifi_ssid: "YourNetwork"
wifi_password: "your-wifi-password"
fallback_password: "any-password-you-choose"    # for the setup hotspot
```

The config also pins a static address, so change `manual_ip` to fit your
network: `static_ip` to a free address and `gateway` to your router. Or drop the
`manual_ip` block entirely and give the board a DHCP reservation instead. The
address you land on is the one you enter when pairing the bed.

Then build and flash it. The **first** flash has to go over USB, because the
board has no firmware to update over the air yet:

```bash
esphome run esphome/linak-bed-proxy.yaml
```

Without ESPHome installed locally, the ESPHome Device Builder add-on does the
same from a browser: add the config, compile, download the **factory** binary
and write it with [web.esphome.io](https://web.esphome.io) over USB. Every flash
after the first one goes over WiFi on its own.

## Locking the board

Nothing in the config asks for a password, so anyone on the same network can control the beds
through the board or put other firmware on it. To close it, add these to the blocks that are
already there, with the values in `secrets.yaml`:

```yaml
api:
  encryption:
    key: !secret api_encryption_key       # 32 random bytes in base64

ota:
  - platform: esphome
    encryption:                           # uses the API key above
  - platform: web_server                  # protected by web_server: auth: below

web_server:
  auth:
    type: digest
    username: admin
    password: !secret web_password
```

Enter the same encryption key in the app, below the proxy address. The app's own firmware
updates are for the published firmware, so a board with your own build is left alone.

## After flashing

On an ESP32-C3 the USB port is the chip's own native USB. If the board comes up
unresponsive after flashing, it is sitting in the ROM bootloader. A reset over
the serial line does not always get it out, so unplug it and plug it back in.

Notes that matter on an ESP32-C3:

- `esp-idf` framework, BLE 5.0 disabled: the C3 shares one core between WiFi
  and BLE and has 400 KB SRAM
- `power_save_mode: NONE` avoids WiFi/BLE radio contention
- `connection_slots: 2` for two beds
- `captive_portal` is deliberately left out; together with `web_server` it can
  push *Max Free Block* below the ~25 KB where GATT becomes unreliable
