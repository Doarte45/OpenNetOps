# VyOS grammar: licence notice

Everything in this directory (`vyos_grammar/`) is licensed under the GNU
General Public License, version 2 or (at your option) any later version. A
copy is in [COPYING](COPYING). This differs from the rest of OpenNetOps, which
is MIT-licensed.

This directory is derived from [vyos-1x](https://github.com/vyos/vyos-1x),
Copyright VyOS maintainers and contributors <maintainers@vyos.io>, licensed
GPL-2.0-or-later, at commit `d6fdf9db8497164921afb28abc22f1c7bcd18f52`:

- `config/*.json` and `meta.json` are generated from vyos-1x's
  `interface-definitions/` XML, including its help text, by
  `backend/scripts/grammar/generate_vyos_grammar.py`. Changes from the
  original: converted from XML to a compact JSON encoding; nothing else.
- `validators.py` ports vyos-1x's `src/validators/` scripts to Python.
- `native.py` reimplements, from their observed output, the validators that
  VyOS ships as compiled programs (ipaddrcheck and vyos-utils' `numeric` and
  `url`).
- `system.json` holds name lists read from a VyOS image: service names from
  `/etc/services`, time zone names, and dynamic-DNS protocol names.
- `__init__.py` and `walk.py` read and walk the grammar above.

VyOS is a registered trademark of VyOS Networks. OpenNetOps is not affiliated
with or endorsed by VyOS Networks or the VyOS project.
