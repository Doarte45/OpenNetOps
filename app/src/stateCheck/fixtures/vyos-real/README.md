# Real VyOS output

Captured from VyOS `2026.02.12-0026-rolling` (FRR 10) on the GNS3 lab. Each
VM has four NICs (`eth0`–`eth3`). See `docs/adr/0006-vyos-parity.md`.

Each folder with a `scenario.toml` is a scenario: its Nodes, Links,
configurations, the op-mode commands captured (one `<Device>__<command>.txt`
each) and configuration sessions (`sessions.json`, rows of
`[device, command, output]`). Capture or re-capture one with

    backend/.venv/bin/python backend/scripts/capture/capture_vyos.py <scenario>

which builds a throwaway GNS3 project, configures it over the consoles,
writes the outputs and `meta.json` here, and deletes the project.

- `base/`: three routers in a line, R1 —eth0/eth0— R2 —eth1/eth0— R3
  (captured by hand on 2026-12-01; their password hash was replaced by the
  Simulator's placeholder).
- `edge/`: the base lab with R1 gaining edge-case static routes and R3 losing
  its default route.
- `grammar/`: what VyOS says to `set`/`delete` paths it refuses, and how it
  shows configuration the Simulator stores without simulating.
- `config-errors.json`: what each refused configuration command prints.
- `ospf/`: OSPF output from a four-router, two-area lab (see
  `backend/tests/fixtures/ospf-real.json`, which holds all its captures).

Three suites read these files: `vyos.real.test.ts` checks the app's VyOS
parsers against them, `backend/tests/test_vyos_parity.py` checks that the
Simulator prints the same thing for the same network (MAC addresses, the
password hash, timings and route ages aside), and `backend/tests/test_sim.py`
checks the refused commands. Re-capture after upgrading the lab's VyOS image.
