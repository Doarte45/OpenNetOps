# samples

## Setup.onops — a simulated three-site network

The default sample is a small network of Simulated devices: three VyOS
routers (`HQ`, `Branch1`, `Branch2`), an unmanaged switch at HQ, and four
VPCS hosts. The sidecar's Simulator answers their commands from the
configuration stored in the file (see `docs/adr/0001-network-simulator.md`) —
no GNS3, SSH, credentials or hardware needed.

It has one deliberate fault: `Branch2` has no route back to the HQ LAN, so
`PC1` can reach `PC3` but not `PC4`.

Use it to exercise the full agent loop offline: chat → tool call → batch
execution → output → summary, including the config-mode approval gate.

### Try it

1. Launch the app (`cd app && npm run dev`).
2. Click **Cancel** on the Unlock dialog — simulated devices never need the Vault.
3. Click **Open example topology**.
4. Ask the agent things like:
   - *"What devices do I have?"*
   - *"Show the routing table on every router"*
   - *"Can PC1 reach PC4? If not, find out why and fix it"* (finds the
     missing route on Branch2 and asks for approval before the `commit`)

## Adding a real device

To exercise netmiko against a real device, you'll need:

1. A reachable device (lab VM, Cisco DevNet sandbox, hardware on your LAN).
2. A Vault with a credential for it: unlock (or create) one in the Unlock
   dialog, then add the credential in **File → Manage credentials…**.
3. A node pointed at the device: set its OS, management address and
   credential in the inspector, which writes a `netops` block like this into
   the `.onops` file:

```json
{
  "name": "VyOS-1",
  "netops": {
    "vendor": "vyos",
    "mgmt_ip": "192.168.122.10",
    "credential_ref": "lab-default"
  }
}
```

Supported vendor identifiers are listed in
`backend/opennetops_backend/vendors.py`.
