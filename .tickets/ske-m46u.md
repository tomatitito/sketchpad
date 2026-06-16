---
id: ske-m46u
status: closed
deps: []
links: []
created: 2026-06-11T16:49:45Z
type: feature
priority: 2
assignee: Jens Kouros
tags: [frontend, pi-extension]
---
# Add cancel current sketch option

Add an option to cancel/close the current sketch session without sending it to the agent. The browser UI should expose a clear Cancel action while sketching, especially when launched from pi via /sketch. Cancel should dismiss/close the sketch view when possible and not save/send accidentally.

## Acceptance Criteria

A user can cancel the current sketch from the web UI. Cancel does not call Send to Agent. If launched from pi/browser, the action closes the tab/window when permitted or shows guidance if the browser blocks closing. Existing save/export/send behavior continues to work.

