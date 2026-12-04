# OpenNetOps saves only `.onops`; a `.gns3` file is import-only

A **Topology** is saved as an `.onops` file: JSON holding its **Nodes**, **Links**, annotations, each **Device**'s settings (**Vendor**, management address, credential reference, and a **Simulated device**'s configuration), and, for a Topology linked to a GNS3 project, the baseline it last agreed with the GNS3 server. Credentials themselves never go in it; they stay in the **Vault**, referenced by name.

A `.gns3` project file can be opened, but it is converted on the way in. The opened path isn't adopted, so the next Save goes through Save As with an `.onops` name, and the `.gns3` file is never written. A live GNS3 project is changed through the GNS3 server's API (File → Open from GNS3 server…), never by editing its file.

## Considered options

- **Save back into `.gns3`**: users could stay in one file, but the GNS3 format has nowhere to keep **Vendors**, credential references, Simulator configuration or sync baselines, and a GNS3 GUI that rewrites the file would drop them. Writing it ourselves also risks corrupting a project GNS3 owns.
- **Keep OpenNetOps data in a side file next to the `.gns3`**: two files to keep in step, and no answer for Topologies that don't come from GNS3.
- **A database or app-private store instead of files**: harder to share, diff, attach to an issue or keep in git.

## Consequences

- `.onops` is the one format we must keep loading. Old files are converted on load rather than rejected (for example, the retired `fake` **Vendor**, see `0001-network-simulator.md`), and every save writes the current shape.
- Saving an imported `.gns3` is always Save As.
- Reconciling with GNS3 (edits made while disconnected, changes made in the GNS3 GUI) works from the baseline saved in the `.onops` file; where both sides changed the same thing, GNS3 wins and the user is told.
- Because files carry no secrets, a Topology can be shared or attached to a bug report as is (management addresses aside).
