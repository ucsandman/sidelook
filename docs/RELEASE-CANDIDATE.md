# Sidelook 0.18.2 · published 2026-12-30

The refund workflow now tracks the state of each governed write explicitly.
See [the lifecycle](../lib/agent/lifecycle.mjs) for the transition rules.
The README starts with a refund and a way to exercise the workflow without connecting live apps.

## Before publishing

Run the agent scenarios and Windows checks from [Development and verification](../README.md#development-and-verification).
Check the package and installer versions together. Build and test on clean Windows, verify signing status
and the checksum, and check the download with Defender. Keep the existing download pinned until that passes.
Published as [v0.18.2](https://github.com/ucsandman/sidelook/releases/tag/v0.18.2). Evidence is in [SITE.md](SITE.md).
