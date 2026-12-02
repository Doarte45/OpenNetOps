# Real VyOS output

Captured on 2026-12-01 from VyOS `2026.02.12-0026-rolling` (FRR 10) running
on GNS3, three routers in a line: R1 —eth0/eth0— R2 —eth1/eth0— R3. Each VM
has four NICs (`eth0`–`eth3`). The password hash in
`show configuration commands` is replaced by the Simulator's placeholder.

- `base/`: the configurations `R1`, `R2`, `R3` in `backend/tests/test_sim.py`.
- `edge/`: then R1 gains `R1_EDGE` (blackhole, interface and recursive
  static routes, an address on an unlinked NIC) and R3 loses its default
  route.
- `config-errors.json`: what each refused configuration command prints.
- `ospf/`: OSPF output from a second lab, four routers in two areas (see
  `backend/tests/fixtures/ospf-real.json`, which holds all its captures).

Two suites read these files: `vyos.real.test.ts` checks the app's VyOS parsers
against them, and `backend/tests/test_sim.py` checks that the Simulator prints
the same thing for the same network (MAC addresses, timings and route ages
aside). Re-capture after upgrading the lab's VyOS image.
