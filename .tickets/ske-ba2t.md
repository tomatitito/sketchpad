---
id: ske-ba2t
status: closed
deps: []
links: []
created: 2026-06-11T15:19:17Z
type: epic
priority: 1
assignee: Jens Kouros
tags: [sketchpad, excalidraw, pi]
---
# Sketchpad standalone app and pi extension

Build a global sketchpad based on Excalidraw that works standalone and integrates with pi. The standalone app lets users draw, save, reopen, and export sketches. The pi extension can open the app from /sketch and send saved sketches to the active agent as image context.

## Design

Architecture: a standalone local web app/server in ~/devel/personal/sketchpad, packaged for global use. The pi extension lives in the same repo and can be installed globally under ~/.pi/agent/extensions/sketchpad. Storage defaults to project-local .pi/sketches when launched from pi, with a global library fallback when run standalone. Browser UI uses @excalidraw/excalidraw; pi integration uses extension commands, tools, and pi.sendUserMessage with PNG image content.

## Acceptance Criteria

A user can run the app standalone, create sketches, save/load/export them, install the global pi extension, run /sketch in any project, and send a sketch to the current agent as PNG image context plus metadata.

