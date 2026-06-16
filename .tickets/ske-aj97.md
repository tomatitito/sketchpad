---
id: ske-aj97
status: closed
deps: [ske-nj5a, ske-o7cs]
links: []
created: 2026-06-11T15:19:17Z
type: feature
priority: 2
assignee: Jens Kouros
parent: ske-ba2t
tags: [cli, standalone]
---
# Create standalone CLI/server launcher

Provide a command such as pi-sketchpad or sketchpad that starts/reuses the local server and opens the browser. It should work with no pi process running.

## Design

Server listens on localhost with configurable port, writes a small state file under ~/.pi/sketchpad/server.json, and opens the default browser. If an existing healthy server is running, reuse it.

## Acceptance Criteria

Running the CLI opens the sketchpad in a browser and allows creating/saving sketches in the global library or explicit --workspace path.

