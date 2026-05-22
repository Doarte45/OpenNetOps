# samples

## Setup.onops — four fake devices

The default sample is a small simulated network: `HQ`, `Branch1`, `Branch2`,
and `Switch1`, all using `vendor: "fake"`. The sidecar handles fake devices in
memory (see `backend/opennetops_backend/fake_device.py`) — no SSH, no
credentials, no hardware needed.

Use this to exercise the full agent loop offline: chat → tool call → batch
execution → output → summary, including the config-mode approval gate.

### Try it

1. Launch the app (`cd app && npm run dev`).
2. In the Unlock dialog, click **Skip — fake devices only**.
3. Click **Open topology…**, select `samples/Setup.onops`.
4. Ask the agent things like:
   - *"What devices do I have?"*
   - *"Show me the version on HQ"*
   - *"Compare the routing tables on HQ, Branch1, and Branch2"* (should produce one tool call with three parallel batches)
   - *"Shut down eth2 on Branch1"* (should trigger the approval modal)

The output is canned but realistic enough to verify the agent is correctly
emitting structured batches, executing in parallel, and rendering responses.

## Adding a real device

To exercise netmiko against a real device, you'll need:

1. A reachable device (lab VM, Cisco DevNet sandbox, hardware on your LAN).
2. The Unlock dialog completed with a real master password to create
   `creds.enc`, and a credential added — easiest way for now is the snippet
   below until the credential-manager UI lands:

```powershell
cd ..\backend
.venv\Scripts\python -c "from pathlib import Path; from opennetops_backend.creds import CredentialStore, Credential; s = CredentialStore.unlock(Path('../creds.enc'), 'YOUR-MASTER-PASSWORD'); s.put('lab-default', Credential(username='admin', password='admin'))"
```

3. A node in your `.onops` file whose `netops` block points at the device,
   e.g.:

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
