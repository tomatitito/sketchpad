---
id: ske-x3f3
status: closed
deps: [ske-nj5a, ske-o7cs]
links: []
created: 2026-06-11T15:19:17Z
type: feature
priority: 1
assignee: Jens Kouros
parent: ske-ba2t
tags: [pi-extension, commands]
---
# Implement global pi extension commands

Implement the pi extension entrypoint with /sketch commands to open the app, list sketches, open a sketch, and send a sketch to the current agent.

## Design

Commands: /sketch [new|open|list|send|latest]. On /sketch, start/reuse server with cwd as workspace and open browser. Use ctx.ui for selection and notifications. Store extension globally, but sketches project-locally.

## Acceptance Criteria

/sketch opens the app from any pi project. /sketch list shows project sketches. /sketch send <id> injects a user message with text and PNG image content.

