# Serial bridge server — plan

Unlocks the CNCjs-style capabilities that browser-only Web Serial can't
do: Firefox/Safari clients, multiple simultaneous viewers, and hosting
the bridge on a Raspberry Pi or other always-on machine next to the
plotter. The UI stays exactly as it is today — only the transport
behind `SerialPortConnection` changes.

## Architecture

```
┌──────────────┐  WebSocket   ┌───────────────────┐  USB    ┌────────┐
│  Browser UI  │◄────────────►│  bridge server.ts │────────►│ Plotter│
│ (any browser)│  JSON frames │  Bun + serialport │ (ttyUSB)│ (GRBL) │
└──────────────┘              └───────────────────┘         └────────┘
```

The bridge is intentionally tiny (~150 lines): serial byte ↔ WebSocket
frame plumbing, plus a thin protocol. All the GRBL smarts
(`GrblStreamer`, ok/error pacing, progress) already live in
`src/serial.ts` and are transport-agnostic — they run unchanged.

## Wire protocol (JSON over one WebSocket)

Client → server:

| message | payload | purpose |
| --- | --- | --- |
| `list` | — | enumerate `navigator`-equivalent ports (`serialport` `SerialPort.list()`) |
| `open` | `{ path, baudRate }` | open the port, start the read loop |
| `write` | `{ data: string \| number[] }` | one line / raw bytes (real-time chars stay byte-safe) |
| `close` | — | flush + close |

Server → client:

| message | payload | purpose |
| --- | --- | --- |
| `ports` | `[{ path, manufacturer, serialNumber }]` | reply to `list` |
| `line` | `{ text }` | one decoded line from the plotter (fed straight into `GrblStreamer.feed`) |
| `opened` / `closed` / `error` | `{ message? }` | lifecycle |

Framing, line-splitting and reconnect handling stay server-side, so the
browser receives clean lines — identical to what the current
`SerialPortConnection` read loop produces.

## Client-side integration

New class in `src/serial.ts`, same public surface as
`SerialPortConnection` (`connect`, `sendCommand`, `stream`, `pause`,
`resume`, `cancel`, `disconnect`, `connected`):

```ts
class BridgeConnection {
  // WebSocket-backed transport wrapping the same GrblStreamer
}
```

Both pages gain a transport selector: **USB (this browser)** vs
**Bridge (server)** with a bridge URL. Everything above the transport —
DRO, MDI, probe, file streaming — works untouched.

## Auth & transport security

- Designed to sit **inside a tailnet**: bind to the tailnet interface
  only; `tailscale serve --https` in front gives valid TLS if wanted.
- Optional shared-token check on the WebSocket upgrade
  (`?token=…` compared against `BRIDGE_TOKEN` env var).
- No origin-based security relied on beyond that — it is a LAN/tailnet
  tool, not a public service.

## Deployment (target: Raspberry Pi)

1. `bun install` with `serialport` added as a dependency.
2. systemd unit `svg2gcode-bridge.service`:
   `ExecStart=/usr/bin/bun run bridge.ts`, `Restart=always`,
   `User=pi` (member of `dialout` for `/dev/ttyUSB0`).
3. Advertise with `tailscale serve --bg --https=443 http://localhost:9001`.

## Open questions / later phases

- Write arbitration when two tabs connect: first-come writer lock, other
  clients get read-only status (DRO still live). Phase 2.
- Server-side job queue with named presets. Phase 3.
- The bridge never buffers whole files; the browser still streams
  line-by-line through `GrblStreamer` so ok/error pacing and cancel
  semantics remain identical to today.
