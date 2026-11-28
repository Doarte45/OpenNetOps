"""PyInstaller entry point for the frozen sidecar (see opennetops-backend.spec)."""

import sys


def _self_test() -> None:
    # netmiko is imported lazily by the executor, so a normal start doesn't
    # prove PyInstaller collected it. Exercise the heavy imports directly.
    import ntc_templates  # noqa: F401
    from netmiko import ConnectHandler  # noqa: F401
    from netmiko.ssh_dispatcher import CLASS_MAPPER

    from opennetops_backend.creds import CredentialStore  # noqa: F401

    print(f"self-test ok: {len(CLASS_MAPPER)} netmiko drivers")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        _self_test()
    else:
        from opennetops_backend.main import run

        run()
