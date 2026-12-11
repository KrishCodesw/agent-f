## 20 Figures

The figures are UML and flow diagrams of the design. The figure numbers match the references in the text.

### Figure 1: Components and lanes

&#91;embedded content: component view, 3 lanes and 1 hub\]

Three lanes reach the hub. The runner and the connector use the connector gateway. MCP agents use the MCP gateway.

### Figure 2: Deployment on one host

&#91;embedded content: deployment view, one host and two networks\]

Only `caddy` and `livekit` publish ports. The `runner` is on the network `app` and cannot reach the database.

### Figure 3: Data relations

&#91;embedded content: data relations, 11 tables\]

Each arrow runs from a child table to the table that it references. Section 6.2 lists all foreign keys.

### Figure 4: Adapter classes

&#91;embedded content: class diagram, adapter side\]

The Claude Code adapter and the OpenCode adapter implement the same interface. Both use the same policy engine, and their events go to the sequencer.

### Figure 5: Event ingest

&#91;embedded content: sequence, event ingest\]

The hub stores a batch, then it sends the `ack` to the producer and the event to each subscribed dashboard.

### Figure 6: Approval flow

&#91;embedded content: sequence, approval flow\]

The hub accepts the first decision only. If no decision arrives in 10 minutes, the hub sets the approval to `expired` and sends `denied`.

### Figure 7: States

&#91;embedded content: state machines, agent and task\]

The hub changes a state only when it stores the event that the figure shows on the arrow.

### Figure 8: Voice call

&#91;embedded content: sequence, voice call\]

The operator hears an acknowledgement from the system part first. The operator hears the agent reply when the agent sends its `message.final` event.
