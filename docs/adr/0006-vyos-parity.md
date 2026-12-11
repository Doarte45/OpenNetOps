# The simulated VyOS speaks VyOS's own grammar, and parity with real VyOS is measured

Amends `0001-network-simulator.md`. Agents and **State checks** treat a simulated VyOS as if it were real, so where the **Simulator** differs from real VyOS, they learn the wrong lesson or report the wrong **Finding**. We therefore aim for parity with the lab's VyOS image (`2026.02.12-0026-rolling`, vyos-1x commit `d6fdf9db8`), scoped in tiers:

- **Tier 1** is everything the app's agents, Quick actions and State checks use today. **Tier 2** is the common CCNA/CCNP surface: interfaces (VLANs, dummy, bridge, bonding, IPv6), static routes, OSPF, BGP, NAT, firewall, DHCP, DNS, NTP, policy (route-maps, prefix-lists and access-lists) and the matching `show` commands. Both get simulated behaviour, built in that order, one pull request per step.
- **The long tail** is everything else VyOS accepts. It is accepted and stored, but has no effect.

## Decisions

- **The grammar is generated, not written by hand.** `backend/scripts/grammar/generate_vyos_grammar.py` compiles vyos-1x's XML interface definitions at the pinned commit into `backend/opennetops_backend/sim/vyos_grammar/config/*.json`. `set` and `delete` are checked against it, so every path real VyOS takes is taken, and typos fail with VyOS's own error (`Configuration path: [...] is not valid`, a validator's message and `Value validation failed`). Values are checked by Python ports of VyOS's validators (`vyos_grammar/validators.py`), and real VyOS's verdict and message on a bank of sample values are recorded in `backend/tests/fixtures/vyos-validators-real.json`.
- **Long-tail configuration is stored without behaviour.** In `vyos_config.py`, `SCHEMA` now declares which paths the Simulator gives behaviour to. Any other valid path is stored, shown by `show configuration`, and ignored when the network is built. A `config` batch that commits such paths ends with a `% [simulated] stored without simulated behaviour` note listing them, so an agent can still tell a Simulator gap from its own mistake. The Terminal session prints no note, since it imitates the real CLI. This replaces 0001's rule that such paths answer `% [simulated] command not supported` and reject the batch.
- **Op-mode commands the Simulator doesn't answer keep the marker.** An op-mode command has no honest stand-in output, so it still answers `% [simulated] command not supported`.
- **Real output is captured by a script, not by hand.** `backend/scripts/capture/capture_vyos.py <scenario>` reads `app/src/stateCheck/fixtures/vyos-real/<scenario>/scenario.toml` (Nodes, Links, configurations, op-mode commands and configuration sessions). It builds a throwaway GNS3 project, configures it over the consoles, writes the outputs next to the scenario and deletes the project. It runs on demand against the lab, never in CI.
- **Parity is a ratchet.** `backend/tests/test_vyos_parity.py` replays every scenario on the Simulator. Outputs that don't match yet are listed in `backend/tests/fixtures/vyos-parity-baseline.json`, a list that may only shrink. The baseline also counts the grammar leaves the Simulator simulates, which may only grow. Values that differ on every run (MACs, ages, timings) are blanked out of both sides in one place, `backend/tests/vyos_real.py`.

## Considered options

- **Hand-extend the old schema path by path.** It never ends, and every gap shows up as a wrong "not supported".
- **Scrape the grammar from a running router** (`?`, tab completion, or the image's `node.def` templates). The image does ship the compiled grammar, but copying it out takes the lab and much longer than reading the XML at the same commit. Captures still check the result.
- **Reject long-tail paths with a Simulator error.** It keeps the Simulator honest, but agents would see failures real VyOS never gives.

## Consequences

- Upgrading the lab image means re-pinning `VYOS_1X_COMMIT`, regenerating the grammar, re-capturing the validators (`capture_validators.py`) and every scenario, and tightening the baseline.
- Validators that depend on the router's own state (files, kernel modules, wireless hardware) are not ported, and they accept every value.
- Config-mode `?` help still lists only simulated paths. Generating it and the op-mode tree from the XML is the next step.
