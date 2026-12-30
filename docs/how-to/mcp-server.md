---
id: ea1df436-4f66-4229-acbe-321b20c7d603
type: procedural
created: 2026-11-27T06:30:00Z
modified: 2026-12-30T16:22:17Z
namespace: _procedural/learning
title: Give an AI agent your vault as memory over MCP
tags:
- how-to
- mcp
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-11-27T06:30:00Z
  recordedAt: 2026-11-27T06:30:00Z
  ttl: P1Y
provenance:
  "@type": Provenance
  sourceType: agent_inferred
  trustLevel: moderate_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the plugin source and from runs of evals/mcp-client against Claude Code 2.1.332
relationships:
- type: relates-to
  target: ../reference/mcp.md
- type: relates-to
  target: ../reference/settings.md
- type: relates-to
  target: semantic-search.md
- type: relates-to
  target: ontologies-and-entities.md
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Give an AI agent your vault as memory over MCP
  entity_type: how-to-guide
description: Turn on the plugin's MCP server for a vault, connect Claude Code to it, let an agent read, walk the graph and, if you choose, write concepts, and review what it wrote (desktop only).
diataxis_type: how-to
---

# Give an AI agent your vault as memory over MCP

Desktop only. The plugin can serve a vault's concepts, typed relationships
and semantic search to an MCP client running on the same computer, such as
Claude Code. The server is off until you turn it on, for each vault
separately. It listens on `127.0.0.1` only.

## 1. Turn the server on

1. **Settings → MIF → MCP server (desktop):** turn it on. The description
   under the switch shows the address, for example
   `http://127.0.0.1:27182/mcp`. The first time, the plugin generates a
   token for this vault.
2. **Vault purpose:** write one line saying what this vault's memory is for.
   An agent connected to several vaults uses it to choose between them.

If the switch turns itself back off, the description says why. The usual
reason is that the port is in use: see *Use several vaults* below.

## 2. Connect Claude Code

1. **Settings → MIF → MCP token → Copy client command.** The command on the
   clipboard contains the token.
2. Paste it into a terminal in the folder you work in. It has this form:

   ```bash
   claude mcp add --transport http mif-vault-<vault> http://127.0.0.1:27182/mcp --header "Authorization: Bearer <token>"
   ```

3. Start Claude Code and run `/mcp`. The server shows as connected, with its
   tools, resources and prompts counted.

A client must run on this computer and accept a `localhost` address. A
connector added in Claude's web or desktop settings cannot reach
`127.0.0.1`.

## 3. Ask about what the vault holds

Ask in your own words; the agent has tools to read a concept by its title,
follow relationships, list concepts by their facts, and search by meaning.
Every answer from the vault states the concept's freshness and trust, so
the agent can tell you how far to rely on it.

A search returns what holds now. When an old version of a fact matches, the
agent gets the concept that replaced it, with the old version as a note
under it, so it does not repeat a value that was superseded. You can also
ask about time directly:

- "What was our returns policy last March?" The agent searches with
  `as_of` and gets the version valid then.
- "What changed since June?" The agent calls `mif_vault_list_changes` and
  gets each concept that was superseded, what replaced it and when, and
  each concept that ended with nothing replacing it.

The server also offers prompts, which Claude Code shows as commands:

```text
/mcp__mif-vault-<vault>__mif_vault_recall rate limits
```

```text
/mcp__mif-vault-<vault>__mif_vault_guide
```

To hand the agent one concept, type `@`, choose the server, and pick the
concept by its title.

Search by meaning needs `mif-cli` and an ingested bundle: see
[Search concepts by meaning with mif-cli](semantic-search.md). Without them
the agent is told so and uses titles and lists.

## 4. Let an agent walk the graph, if you want that

The agent can already list a concept's relationships. Two more tools return
a piece of the graph itself, by id, without reading any concept:

1. **Settings → MIF → MCP graph tools:** turn it on. It is off by default.
   The server does not restart. Claude Code picks the tools up when it next
   asks for the list; if they do not show, run `/mcp` and reconnect.
2. Ask a question about how things are connected:
   - "What surrounds the returns policy?" The agent calls
     `mif_vault_expand_neighborhood` and gets the concepts one or two
     relationships away, with the relationships among them.
   - "How is the sprocket connected to the foundry?" The agent calls
     `mif_vault_find_path` and gets the shortest paths between the two. If
     there is none within the hops it looked, it is told so.
3. When the agent has a name and no id, it calls
   `mif_vault_search_concepts` with `name`. That matches the name against
   titles, codes in titles, and entity names and aliases, and allows for
   typing slips, another word order, and missing accents. It needs no
   vector store.

Both tools are bounded: at most two relationships out and 60 concepts for a
neighbourhood, at most six hops and five paths for a path. An answer that
was cut says so and counts what was left out. The tools' descriptions list
the relationship types your ontologies define, so the agent knows what each
type means in this vault. To keep that list to the ontologies the vault
uses, set **Ontologies to load** to **Only those the vault uses**: see
[Use ontologies, namespaces, and entities](ontologies-and-entities.md).

Turning the setting off removes the two tools and the `name` argument and
leaves everything else as it was. [MCP server](../reference/mcp.md#graph-tools)
has the details.

## 5. Let an agent write, if you want that

Agents can only read until you turn **Settings → MIF → Allow MCP writes**
on. With it on, an agent can:

- create a concept, or supersede one (the old concept is kept, with its
  validity ended, and relationships that other concepts declared to it are
  pointed at the new one);
- edit a concept's text, or merge concepts into one;
- add, change or remove a typed relationship;
- add a citation, record an entity, or add an entity reference;
- bring the vector store up to date.

What protects the vault:

- A note you are editing is never written to. The agent is told to try
  again later.
- A change that would make a note invalid MIF is refused. With
  [strict mode](../reference/settings.md#strict-mode) on, so is one that leaves
  a record with errors of its ontology, or an entity file that would not
  describe its entity.
- Superseding a concept, and changing or removing a relationship, need your
  agreement: Claude Code shows a form, and nothing happens until you answer.
- A notice appears in Obsidian for every write, and every write is recorded
  in `mcp-audit.log` in the plugin's folder.
- **MCP write limit** caps writes at 30 in 10 minutes unless you change it.

## 6. Review what an agent wrote

A concept an agent writes, edits or merges into is marked as unverified,
with the agent's name. Until you review it, anyone recalling it is told its
trust is "uncertain".

While anything waits, Obsidian says so in four places: a notice that stays
until you answer it (**Remind me later** brings it back in four hours,
clicking it away in fifteen minutes, and one more concept at once), a count
in the status bar, a count on the ribbon's robot icon, and a banner on the
note itself.

1. Choose **Review now** in the notice, click a count, or run **MIF: Open
   agent review panel**.
2. For each concept: open it, read it, then either
   - choose a trust level and **Promote** ("User stated" is the default), or
   - **Reject**, which moves it to the trash. If it superseded a concept,
     that concept becomes valid again, and relationships that were pointed
     at the rejected concept point at it again.

An agent can also write straight into the vault's files, past the server,
with a trust level of its own choosing. Where agents have done so, a notice
asks once whether to list new ones too (**Settings → MIF → Review notes
agents write into files**).

- Only notes written after you turn it on are listed. Those there before are
  recorded by id in the bundle's `.mif/agent-review.json`.
- What makes a note an agent's is its own `provenance.sourceType`,
  `agent_inferred`. An agent that leaves it out, or claims another, is not
  listed.
- **Accept as is** takes a note off the list without changing it. A later
  edit of it in its file does not bring it back: nothing on disk tells your
  edit from an agent's.
- Until you review one, recall states the trust the agent gave it.

## Use several vaults

Each vault has its own port and token, so several can serve at once. Give
the second vault a different **MCP port**, and add it to Claude Code with
its own copied command. A client pointed at the wrong vault's port is
refused, because the token is another vault's.

## If something does not work

| What you see | What to do |
|---|---|
| The switch turns itself off; the description says the port is in use | Another vault or program has the port. Set a different **MCP port**. |
| Claude Code reports 401 or "unauthorized" | The token changed. Copy the client command again and re-add the server. |
| Claude Code reports "SDK auth failed: Dynamic Client Registration rejected (HTTP 404)" | The same problem as a 401: the token was refused, and Claude Code then tried OAuth, which this server does not have. Check the server points at this vault's port, then copy the client command again and re-add the server. |
| Claude Code reports `ECONNREFUSED` | Nothing is listening on the port: this vault is not open in Obsidian, or the MCP server is off. Open the vault, then reconnect the server in Claude Code. |
| The description says `mcp.cjs` is missing | Reinstall the plugin's files. The plugin writes this file itself when the server first starts. |
| The agent says search is unavailable | Set up `mif-cli` and ingest the bundle, or let it work from titles and lists. |
| A prompt run as a command seems to get only its first word | Claude Code passes a prompt's arguments word by word. The prompts tell the agent to use everything you typed, so carry on; quoting does not help. |
| The agent cannot write | **Allow MCP writes** is off, or the write limit was reached; the agent's error says which. |

## Relationships

- relates-to [MCP server](../reference/mcp.md)
- relates-to [Settings](../reference/settings.md)
- relates-to [Search concepts by meaning with mif-cli](semantic-search.md)
- relates-to [Use ontologies, namespaces, and entities](ontologies-and-entities.md)
