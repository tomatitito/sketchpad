---
id: ske-op52
status: closed
deps: [ske-nj5a, ske-o7cs]
links: []
created: 2026-06-11T15:19:17Z
type: feature
priority: 1
assignee: Jens Kouros
parent: ske-ba2t
tags: [frontend, excalidraw]
---
# Build Excalidraw web UI MVP

Implement a browser UI using @excalidraw/excalidraw. It should create/edit sketches, load initial scene data, show sketch title, and expose Save, Export PNG, Export SVG, and Send to Agent controls where available.

## Design

Use React + Vite. Import Excalidraw and @excalidraw/excalidraw/index.css. Use ExcalidrawImperativeAPI to read scene elements/appState/files and SDK export helpers to generate PNG/SVG.

## Acceptance Criteria

A user can open the web app, draw a sketch, save it, reload the page, and see the same sketch again. Exported PNG is usable by vision models.

