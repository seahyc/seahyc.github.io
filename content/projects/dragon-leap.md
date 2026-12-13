---
title: "龙跳墙 DragonLeap"
slug: "dragonleap"
aliases:
  - "/projects/dragon-leap/"
  - "/making/dragon-leap/"
visibility: public
description: "Your own internet on your Mac, wherever you are. A menu bar app that routes through WireGuard routers you already own, keeps local traffic local in any country, suggests faster routes for you to approve, and gives AI agents a command line to check and steer the network."
tech: ["Swift", "Network Extension", "WireGuard", "MCP"]
github: "https://github.com/seahyc/dragon-leap"
weight: -7
date: 2026-12-13
---

I work from places where the network fights back: hotel Wi-Fi, roaming hotspots, and long stretches behind the Great Firewall. My coding agents run for hours, and one dropped connection costs a whole request. DragonLeap sends my Mac's traffic through routers I already own, at home and at the office, and checks that each route really works rather than merely being connected.

- **Exits you own.** WireGuard to your home or office router. No servers to rent, no accounts.
- **Local stays local.** Sites in the country you're in skip the exit, so they stay fast.
- **Suggestions, not surprises.** It measures which services are faster direct on the network you're on and asks before changing anything. It never switches exits by itself.
- **Agent-native.** `dragonctl` and an MCP server let agents read status, run a diagnosis, and propose route changes for you to approve.

[Download for macOS](https://github.com/seahyc/dragon-leap/releases/latest) · [Source code](https://github.com/seahyc/dragon-leap)
