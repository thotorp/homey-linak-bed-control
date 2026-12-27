# What was learned about the protocol

[← Back to the README](../README.md)

Everything below was verified against real hardware. Several points contradict
what is documented publicly.

## Command set

| Function | Code | | Function | Code |
|---|---|---|---|---|
| Foot end up / down | `0x09` / `0x08` | | Both up / down | `0x37` / `0x34` |
| Head end up / down | `0x0B` / `0x0A` | | Sit up | `0x35` |
| Light on / off | `0x92` / `0x93` | | Leg relief | `0x36` |
| Stop | `0xFF` | | | |

Commands are two bytes, `[code, 0x00]`, written to characteristic `99fa0002`.
Motor commands must be repeated every 100 ms; the motor stops on its own within
~200 ms of the last one.

## Corrections to the public documentation

- **`0x03`/`0x02` are not "head up/down".** They do nothing on a TD5. The upper
  section is `0x0B`/`0x0A`, "back" in LINAK's terminology.
- **The per-actuator position characteristics don't exist.** `99fa0025`–`99fa0028`
  and battery `99fa0061` are absent; the bed exposes one status characteristic
  `99fa0003` and the DPG pair `99fa0010`/`99fa0011`.
- **And the status characteristic carries nothing.** Measured 2026-10-11 with
  `tools/read-status.js` on a bonded session: a read of `99fa0003` returns zero
  bytes, and no notification ever arrives, not in idle and not through a full
  six-second movement. Same for the DPG characteristic `99fa0011`, with and
  without the desk wake command `0xFE`. So this control box has no position
  feedback of any kind: presets can only be timed, and "move to 30%" is not
  possible.
- **That measurement is only valid because the CCCD was written by hand.**
  ESPHome's `BluetoothGATTNotifyRequest` does *not* write the descriptor. It
  answers with `BluetoothGATTNotifyResponse` and looks entirely successful, but
  it only registers a callback on the ESP32, leaving the CCCD at `0x0000` so the
  device never sends anything. The app writes `0x0100` to the descriptor itself
  and reads it back to confirm, because an acknowledged write is not proof. The
  first run of the experiment skipped this and produced a confident wrong
  answer.
- **The control service is `99fa0001`**, not `99fa0000` as desk implementations use.
- **The published memory recall codes do nothing here.** `0x0E`, `0x0F`, `0x0C`,
  `0x44`, `0x83` and `0x84` were each held for six seconds on a bonded session
  (2026-10-12, `tools/try-memory.js`). Every write was accepted and the bed did
  not move. The commands were reaching the box: the same session blinked the
  under-bed light between codes, as a signal to the person watching the bed, and
  the light blinked every time. Note that memory positions belong to the TD5
  Advanced control box, so a negative result cannot separate "wrong codes" from
  "this box has no memory". The store codes were deliberately not tried, because
  they would overwrite whatever the owner has saved from the handset.

## Things that cost real debugging time

- **Bonding is mandatory.** Without ESPHome's `PAIR` request, every write to the
  command characteristic returns ATT error 5 (Insufficient Authentication). The
  bond does not survive a disconnect and must be repeated every session. The DPG
  handshake from the desk protocol (`7f 86 00` + 20-byte sequence) is *not* what
  unlocks the channel; it is acknowledged but changes nothing.
- **ESPHome needs an active advertisement subscription for BLE connections to
  work at all.** Without one, connection attempts are torn down instantly with
  `Disconnect before connected` in the ESP log. This looks exactly like a range
  or cache problem and is not.
- **Simultaneous movement cannot be emulated.** Interleaving `0x0B` and `0x09`
  every 100 ms produces no movement whatsoever: each new channel command aborts
  the previous one. Combined movement requires the dedicated `0x3x` codes.
- **Always write with response the first time.** With `response=false` ESPHome
  acknowledges locally regardless of what the bed thinks, so a rejected write
  looks identical to a successful one.
- **Address type cannot be inferred from the MAC.** The beds use random static
  addresses; connecting as PUBLIC gives `error=256` followed by `error=133`.
  Use the type ESPHome reports in the advertisement.
- **A short pulse is not proof.** The upper-section motor needs ~8 s to show
  visible movement where the leg motor needs ~4 s, so a 4-second test made a
  correct command code look wrong.
