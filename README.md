# LINAK Bed for Homey

<p align="center">
  <img src="docs/images/overview.png" alt="LINAK Bed for Homey: an ESP32 running ESPHome links the bed to Homey" width="100%">
</p>

<p>
  <a href="https://homey.app/a/com.thomastorp.linak-bed/"><img src="docs/images/badge-homey.svg" alt="Homey: App Store"></a>
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fthotorp%2Fhomey-linak-bed-control%2Fmain%2Fapp.json&query=%24.version&label=version&color=2ea44f" alt="App version">
  <img src="https://img.shields.io/badge/Homey%20Pro-%E2%89%A5%2012.2.0-475569" alt="Requires Homey Pro 12.2.0 or newer">
  <a href="https://thotorp.github.io/homey-linak-bed-control/"><img src="https://img.shields.io/badge/ESPHome-bluetooth__proxy-18BCF2?logo=esphome&logoColor=white" alt="ESPHome: bluetooth_proxy"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
</p>

**[Installation](#installation)** · **[Screenshots](#screenshots)** · **[Flow cards](#flow-cards)** · **[How it works](#how-it-works)** · **[Protocol](docs/PROTOCOL.md)** · **[Development](#development)**

**LINAK Bed for Homey** controls a LINAK TD4 or TD5 adjustable bed from a Homey Pro over
Bluetooth, through an ESP32 running ESPHome. No cloud, no manufacturer account and no
dependency on the LINAK app.

> [!IMPORTANT]
> You need an **ESP32 placed near the bed**. Aim for better than **−70 dBm** between the two.
> Below that the link fails in confusing ways: the connection succeeds, then times out.
>
> Verified on two Svane Zefir beds with **TD5** control boxes. LINAK's published TD4
> procedure matched what the TD5 does, so TD4 is expected to work. Reports from other beds
> are welcome.

## Highlights

- **Every movement.** Head end and foot end up and down, both at once, sit-up and leg relief.
- **Stop means stop.** Buttons run until you press **Stop**, like the physical remote. A
  new press replaces the running movement, and a maximum run time per device (45 s by default)
  is the safety net.
- **Both beds.** One device drives every paired bed in parallel.
- **Under-bed light.** Its own device, used like any other lamp.
- **Easy installation.** Flash the ESP32 from your browser. No ESPHome or command line.
- **Firmware updates from Homey.** Repair on a bed, and the app settings, show the board's
  version, WiFi signal and temperature, and can install a new version, go back to an earlier
  one, or update by itself at an hour you choose, in the time zone of your Homey.
- **Thirteen languages.** The app, its error messages and the install page follow your language.
- **Shares an existing ESP32.** Encrypted ESPHome nodes are supported, so one that already
  serves Home Assistant can be used as it is.

## Installation

Install [LINAK Bed from the Homey App Store](https://homey.app/a/com.thomastorp.linak-bed/),
then follow the three steps below. You need a Homey Pro with firmware 12.2.0 or newer, an
ESP32, and a bed that advertises as `Bed NNNN`.

### 1. Flash the ESP32

**[Flash it from your browser](https://thotorp.github.io/homey-linak-bed-control/)**.
Plug the board in over USB, click Install, pick the serial port and enter your
WiFi on the page, no ESPHome, Python or command line. It needs Chrome or Edge
on a computer, and works with classic ESP32, C3 and S3 boards.

To build the configuration yourself, with WiFi and a fixed address baked in, see
[ESP32 setup](docs/ESP32_SETUP.md).

> [!NOTE]
> **The board is open on your network.** The firmware from the page has no password: anyone on
> the same network can move the beds through the board, restart it or put other firmware on it.
> Keep it on a network you trust. If it loses its WiFi, it opens a hotspot without a password,
> *LINAK Bed Proxy Setup*, until it is back. A shared password in public firmware would protect
> nobody. To set your own, build the configuration yourself; see
> [Locking the board](docs/ESP32_SETUP.md#locking-the-board).

### 2. Put the bed in pairing mode

The bed only accepts a first connection during its pairing window, and that
window opens **only after a full two-minute power cut**:

1. Unplug the bed's power
2. Wait two whole minutes; shorter cuts do nothing
3. Plug it back in; the light under the bed blinks
4. Add the device in Homey within the next three minutes

Each bed needs its own power cycle. Once a bed has connected successfully it
reconnects freely afterwards.

### 3. Point the app at the proxy

Pairing asks for the ESP32's address as its first step, with a **Test
connection** button that verifies the node is reachable and has
`bluetooth_proxy` enabled. If the proxy ever moves, change the address in the
settings of a bed, under Repair, or in the app settings. It is one address for
all beds, so it changes everywhere.

**Encrypted API.** If the proxy has an `api: encryption: key:` line, paste that
key into the field below the port. Leave it empty for a plaintext node, which
is what the firmware above installs. The app speaks the Noise protocol itself
(`Noise_NNpsk0_25519_ChaChaPoly_SHA256`), with no extra dependencies, so an
ESP32 that already serves Home Assistant can be shared with Homey instead of
being reflashed. New ESPHome configurations generate a key by default, so this
is the normal case for a proxy that existed before this app.

## Screenshots

<p>
  <a href="docs/screenshots/bed-controls.png"><img src="docs/screenshots/bed-controls.png" alt="Bed controls" width="250"></a>
  <a href="docs/screenshots/bed-status.png"><img src="docs/screenshots/bed-status.png" alt="Connection and signal strength" width="250"></a>
  <a href="docs/screenshots/both-beds.png"><img src="docs/screenshots/both-beds.png" alt="Both beds" width="250"></a>
</p>

## Flow cards

| Type | Card |
| --- | --- |
| Trigger | The bed started moving, The bed stopped moving |
| Trigger | A command to the bed failed |
| Trigger | The bed did not answer a measurement |
| Trigger | The Bluetooth signal fell below a level |
| Trigger | New firmware for the proxy is available, The proxy was updated |
| Condition | The bed is / is not moving |
| Condition | The under-bed light is / is not on |
| Condition | The bed is / is not in an error state |
| Condition | The Bluetooth signal is / is not below a level |
| Action | Move a section, Stop all movement |
| Action | Set the bed flat, Go to a position (timed) |
| Action | Set the under-bed light |
| Action | Measure the status now, Reset the connection |

## How it works

```
Homey Pro  ──TCP 6053──▶  ESP32-C3 (ESPHome)  ──BLE──▶  LINAK TD4/TD5 control box
           native API          bluetooth_proxy           99fa0002 / 99fa0011
```

The app speaks the ESPHome native API directly (protobuf, plaintext or encrypted, no
external dependencies) and performs raw GATT through `bluetooth_proxy`. Homey's own
Bluetooth radio is not used. The bed transmits at −8 dBm from under the bed
frame, so a proxy placed nearby is what makes this reliable at all.

The BLE link lingers open for a configurable window after each command
(default 20 s) so subsequent presses respond instantly. **While the link is
open the physical remote does not work**: the control box accepts one
controller at a time. Set the linger to 0 to disconnect immediately instead.

What the bed accepts, and where the public documentation is wrong, is written down in
[What was learned about the protocol](docs/PROTOCOL.md).

## Development

```bash
npm test                              # unit tests, no hardware needed
homey app validate --level publish
homey app run --remote                # dev session on the Homey
homey app install                     # permanent install
```

`tools/read-status.js` is a hardware probe, run from a PC straight at the
ESP32, that reads and subscribes to a bed's status and DPG characteristics while
it moves. It is how the point above was established, and it is the quickest way
to check whether a different LINAK control box does report its position.

Pure logic lives in `lib/` and is covered by `node --test`: the protocol
encoding, the ESPHome wire format, the capability migration, and the command
queue/ticket logic (with a fake client, so the concurrency behaviour is testable
without a bed).

Version history is in [.homeychangelog.json](.homeychangelog.json).

## Credits

Protocol starting points came from
[ha-adjustable-bed](https://github.com/kristofferR/ha-adjustable-bed) and
[linak-desk-spec](https://github.com/anson-vandoren/linak-desk-spec), with the
corrections noted in [docs/PROTOCOL.md](docs/PROTOCOL.md). Capability icons use path data from
[Material Design Icons](https://github.com/Templarian/MaterialDesign); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Disclaimer

This is a community project. It is not made by, affiliated with or endorsed by LINAK.
Product names and logos belong to their owners and are used only to show what the app
works with. The Homey logo is a trademark of Athom B.V.

## License

MIT, see [LICENSE](LICENSE).
