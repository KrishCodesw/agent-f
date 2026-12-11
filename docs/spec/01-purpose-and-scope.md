## 1 Purpose and scope

### 1.1 Purpose

This document defines the design of Agent Hub. Agent Hub is a web system. It connects one organization to many software agents. The operator uses the system to see what each agent does. The operator sends tasks and messages to agents. The operator talks to agents by voice. The operator approves or denies risky actions.

### 1.2 Scope

The system supports three kinds of agent:

- Claude Code agents.
- OpenCode agents.
- Any other agent that can call an MCP server.

The system connects to agents in three ways. Each way is a lane. Chapter 5 describes the lanes.

### 1.3 Non-goals

The system does not train models. The system does not bill customers. The system does not share data between installations. One installation serves one organization.

### 1.4 How to read this document

Chapters 3 and 4 give the requirements and the size of the system. Chapters 5 to 9 give the design and the interfaces. Chapters 10 to 13 give the behavior of each part. Chapters 14 to 19 give the deployment, the checks, the procedures, and the design decisions. Chapter 20 holds the diagrams.

