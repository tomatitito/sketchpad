---
id: ske-kom4
status: closed
deps: [ske-nj5a, ske-op52, ske-aj97, ske-x3f3]
links: []
created: 2026-06-11T15:19:17Z
type: feature
priority: 2
assignee: Jens Kouros
parent: ske-ba2t
tags: [bridge, pi-extension, frontend]
---
# Bridge web app Send to Agent action

Allow the browser app to send the current sketch to the active pi session when launched from pi.

## Design

When /sketch opens the app, create a short-lived bridge token/session tied to that pi runtime. The web UI sees Send to Agent only when bridge is available. On click, save/export current sketch, POST to bridge endpoint, and extension calls pi.sendUserMessage with PNG image content.

## Acceptance Criteria

Clicking Save + Send or Send to Agent from the browser creates a new user message in the active pi session with the sketch attached.

