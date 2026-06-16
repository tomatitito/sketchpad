---
id: ske-0xeq
status: closed
deps: [ske-nj5a, ske-o7cs]
links: []
created: 2026-06-11T15:19:17Z
type: feature
priority: 2
assignee: Jens Kouros
parent: ske-ba2t
tags: [pi-extension, tools]
---
# Register agent tools for sketch discovery and attachment

Expose custom tools the agent can use to inspect available sketches and attach/read them when useful.

## Design

Tools: list_sketches, read_sketch_metadata, attach_sketch. attach_sketch returns text plus image content with base64 PNG. Include promptSnippet and promptGuidelines so models know when to use them.

## Acceptance Criteria

The LLM can list sketches and attach a selected sketch without manual shell commands. Tool results include paths and image content when available.

