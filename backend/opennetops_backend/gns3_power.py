"""Start, stop or reload a set of GNS3 nodes a few at a time.

Each node's failure is collected rather than raised, so one node that won't
start doesn't hide what happened to the rest.
"""

from __future__ import annotations

import asyncio
from typing import Any

from .gns3_nodes import Gns3Error
from .schemas import Gns3NodeActionFailure

# Cap VM starts more tightly than stops/reloads to avoid disk/CPU storms on lab hosts.
_CONCURRENCY = {"start": 2, "stop": 5, "reload": 5}


async def act_on_nodes(
    client: Any, project_id: str, node_ids: list[str], action: str
) -> list[Gns3NodeActionFailure]:
    """Run `action` on each node; return the failures in `node_ids` order."""
    sem = asyncio.Semaphore(_CONCURRENCY[action])

    async def one(node_id: str) -> Gns3NodeActionFailure | None:
        async with sem:
            try:
                await client.node_action(project_id, node_id, action)
            except Gns3Error as e:
                return Gns3NodeActionFailure(node_id=node_id, error=str(e))
        return None

    results = await asyncio.gather(*(one(nid) for nid in node_ids))
    return [r for r in results if r is not None]
