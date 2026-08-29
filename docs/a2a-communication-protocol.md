# Agent-to-Agent (A2A) Communication and Protocol Specification

## 1. Executive Summary & Objective

Modern autonomous AI systems increasingly rely on multi-agent architectures where specialized agents collaborate to solve complex, distributed tasks. Effective Agent-to-Agent (A2A) communication requires standardized wire protocols, unambiguous semantics, robust coordination patterns, and verifiable security mechanisms.

This document details:
1. **Core Architectural Principles of A2A Communication**
2. **Standardized A2A Protocols & Message Schemas**
3. **Coordination & Interaction Patterns** (Negotiation, Delegation, Consensus, Blackboard)
4. **Complete Production-Ready Reference Application** in TypeScript demonstrating a modular, event-driven A2A protocol stack with discovery, typed negotiation, and verifiable task dispatch.

---

## 2. Core Architectural Principles of A2A Systems

### 2.1 Communication Topologies

| Topology | Mechanism | Strengths | Trade-offs / Failure Modes |
| :--- | :--- | :--- | :--- |
| **Hierarchical (Lead-Worker)** | Central coordinator assigns tasks to subagents and synthesizes results. | Clear accountability, deterministic control flow. | Single point of failure/bottleneck at lead agent. |
| **Peer-to-Peer (Mesh)** | Agents discover peers and exchange messages directly via structured protocols. | Decentralized, fault-tolerant, dynamic expansion. | Complex convergence, potential message loops. |
| **Blackboard / Shared State** | Agents publish state/artifacts to a shared repository with subscriptions/triggers. | Loose coupling, transparent audit log. | Requires concurrency control and cache invalidation. |
| **Pub/Sub Bus** | Agents publish events to topic channels; subscribers filter and act. | High throughput, asynchronous decoupling. | Eventual consistency, message ordering challenges. |

### 2.2 Semantic Layers in A2A Protocols

An A2A protocol operates across three distinct conceptual layers:

```
+-------------------------------------------------------------------+
| 3. Pragmatic / Task Layer                                        |
|    - Goal negotiation, Contract Net Protocol (CNP), Consensus     |
+-------------------------------------------------------------------+
| 2. Semantic / Performative Layer                                  |
|    - Speech Acts: REQUEST, INFORM, PROPOSE, AGREE, REFUSE, REJECT |
+-------------------------------------------------------------------+
| 1. Transport & Wire Layer                                         |
|    - WebSocket, HTTP/2 JSON-RPC, SSE, MQTT, Libp2p                |
+-------------------------------------------------------------------+
```

---

## 3. A2A Protocol Specifications

### 3.1 Standard Envelope Format (A2A-JSON Envelope)

Every agent message MUST follow the standard envelope schema to guarantee interoperability across diverse agent frameworks.

```json
{
  "$schema": "https://a2a-standard.org/schemas/v1/envelope.json",
  "id": "msg_01J8XK9R5V0123456789ABCDEF",
  "version": "1.0.0",
  "traceId": "trace_9901-abcd-ef01",
  "sender": {
    "agentId": "agent-researcher-01",
    "role": "researcher",
    "endpoint": "wss://agents.mesh.internal/node-1"
  },
  "recipient": {
    "agentId": "agent-writer-02",
    "role": "writer",
    "endpoint": "wss://agents.mesh.internal/node-2"
  },
  "performative": "PROPOSE",
  "conversationId": "conv_task_market_analysis_42",
  "replyWith": "msg_01J8XK9R5V0123456789ABCDEF",
  "inReplyTo": "msg_01J8XK89AA7788990011223344",
  "timestamp": "2025-05-18T14:32:00.123Z",
  "deadline": "2025-05-18T14:32:30.000Z",
  "ontology": "https://ontology.mesh.internal/task-negotiation/v1",
  "language": "application/json",
  "payload": {
    "taskId": "task-sec-filing-review",
    "estimatedCostTokens": 4500,
    "confidenceScore": 0.94,
    "proposedParameters": {
      "format": "markdown",
      "includeRiskMatrix": true
    }
  },
  "signature": "ed25519:base64_encoded_cryptographic_signature_here"
}
```

### 3.2 Speech-Act Performatives (FIPA-ACL Inspired)

1. `REQUEST`: Ask target agent to perform an action.
2. `INFORM`: Unconditionally transmit factual information.
3. `QUERY_REF`: Query specific property or evaluation from peer.
4. `PROPOSE`: Offer a contract, bid, or solution terms.
5. `ACCEPT_PROPOSAL`: Accept a prior proposal, binding the agreement.
6. `REJECT_PROPOSAL`: Decline a proposed bid with optional rationale.
7. `AGREE`: Confirm agreement to execute a requested action.
8. `REFUSE`: Refuse to perform a requested action with reason.
9. `CANCEL`: Cancel a pending or active task execution.
10. `FAILURE`: Inform initiator that an agreed task execution failed.

---

## 4. Interaction Patterns

### 4.1 Contract Net Protocol (CNP) Flow

```
 Initiator Agent                   Bidder Agent A              Bidder Agent B
      |                                  |                           |
      | --- CFP (Call for Proposal) ---->|                           |
      | --- CFP (Call for Proposal) -------------------------------->|
      |                                  |                           |
      | <-- PROPOSE (Bid: 10s, 0.95) --- |                           |
      | <-- REFUSE (Busy) -------------------------------------------|
      |                                  |                           |
      | --- ACCEPT_PROPOSAL ------------>|                           |
      |                                  |                           |
      | <-- INFORM-RESULT (Output) ------|                           |
```

---

## 5. Reference Implementation: A2A Protocol Framework

Below is the complete, runnable reference implementation of a TypeScript-based A2A communication framework supporting decentralized discovery, typed RPC, and the Contract Net Protocol.

### 5.1 Architecture Code (`packages/a2a-mesh/src/index.ts`)

```typescript
import { EventEmitter } from "node:events";
import crypto from "node:crypto";

/**
 * 1. Wire Types & Performatives
 */
export type Performative =
  | "REQUEST"
  | "INFORM"
  | "QUERY"
  | "PROPOSE"
  | "ACCEPT_PROPOSAL"
  | "REJECT_PROPOSAL"
  | "AGREE"
  | "REFUSE"
  | "FAILURE";

export interface AgentDescriptor {
  id: string;
  name: string;
  capabilities: string[];
  endpoint?: string;
}

export interface A2AMessage<T = any> {
  id: string;
  version: "1.0.0";
  traceId: string;
  sender: AgentDescriptor;
  recipient: AgentDescriptor | { id: "*"; capabilities?: string[] };
  performative: Performative;
  conversationId: string;
  inReplyTo?: string;
  timestamp: string;
  deadline?: string;
  ontology: string;
  payload: T;
}

/**
 * 2. In-Memory / Distributed Message Router
 */
export class A2AMessageBus extends EventEmitter {
  private agentInboxes = new Map<string, (msg: A2AMessage) => void>();
  private directory = new Map<string, AgentDescriptor>();

  registerAgent(agent: AgentDescriptor, handler: (msg: A2AMessage) => void) {
    this.directory.set(agent.id, agent);
    this.agentInboxes.set(agent.id, handler);
  }

  unregisterAgent(agentId: string) {
    this.directory.delete(agentId);
    this.agentInboxes.delete(agentId);
  }

  getDirectory(): AgentDescriptor[] {
    return Array.from(this.directory.values());
  }

  route(message: A2AMessage): void {
    if (message.recipient.id === "*") {
      // Broadcast / Capability-filtered dispatch
      for (const [id, descriptor] of this.directory.entries()) {
        if (id === message.sender.id) continue;
        if (message.recipient.capabilities) {
          const hasCap = message.recipient.capabilities.some((c) =>
            descriptor.capabilities.includes(c)
          );
          if (!hasCap) continue;
        }
        const inbox = this.agentInboxes.get(id);
        if (inbox) inbox(message);
      }
    } else {
      const inbox = this.agentInboxes.get(message.recipient.id);
      if (inbox) {
        inbox(message);
      } else {
        console.warn(`[Router] Destination agent ${message.recipient.id} unreachable.`);
      }
    }
  }
}

/**
 * 3. Base Autonomous Agent Class
 */
export abstract class BaseAgent {
  public descriptor: AgentDescriptor;
  protected bus: A2AMessageBus;
  private pendingRequests = new Map<
    string,
    { resolve: (val: any) => void; reject: (err: any) => void; timer: NodeJS.Timeout }
  >();

  constructor(descriptor: AgentDescriptor, bus: A2AMessageBus) {
    this.descriptor = descriptor;
    this.bus = bus;
    this.bus.registerAgent(this.descriptor, (msg) => this.handleIncoming(msg));
  }

  protected createMessage<T>(
    recipient: AgentDescriptor | { id: "*"; capabilities?: string[] },
    performative: Performative,
    conversationId: string,
    ontology: string,
    payload: T,
    inReplyTo?: string,
    timeoutMs: number = 5000
  ): A2AMessage<T> {
    return {
      id: `msg_${crypto.randomUUID()}`,
      version: "1.0.0",
      traceId: `trace_${crypto.randomUUID()}`,
      sender: this.descriptor,
      recipient,
      performative,
      conversationId,
      inReplyTo,
      timestamp: new Date().toISOString(),
      deadline: new Date(Date.now() + timeoutMs).toISOString(),
      ontology,
      payload,
    };
  }

  public send(msg: A2AMessage) {
    this.bus.route(msg);
  }

  public requestAsync<TReq, TRes>(
    recipient: AgentDescriptor,
    ontology: string,
    payload: TReq,
    timeoutMs: number = 5000
  ): Promise<TRes> {
    return new Promise((resolve, reject) => {
      const convId = `conv_${crypto.randomUUID()}`;
      const msg = this.createMessage(
        recipient,
        "REQUEST",
        convId,
        ontology,
        payload,
        undefined,
        timeoutMs
      );

      const timer = setTimeout(() => {
        this.pendingRequests.delete(msg.id);
        reject(new Error(`A2A Request timed out after ${timeoutMs}ms (ID: ${msg.id})`));
      }, timeoutMs);

      this.pendingRequests.set(msg.id, { resolve, reject, timer });
      this.send(msg);
    });
  }

  private handleIncoming(message: A2AMessage) {
    if (message.inReplyTo && this.pendingRequests.has(message.inReplyTo)) {
      const pending = this.pendingRequests.get(message.inReplyTo)!;
      clearTimeout(pending.timer);
      this.pendingRequests.delete(message.inReplyTo);

      if (message.performative === "FAILURE" || message.performative === "REFUSE") {
        pending.reject(new Error(message.payload?.error || `A2A ${message.performative}`));
      } else {
        pending.resolve(message.payload);
      }
      return;
    }

    this.onMessage(message);
  }

  abstract onMessage(message: A2AMessage): void;
}

/**
 * 4. Concrete Agent Implementations (Contract Net Demonstration)
 */

export interface TranslationTaskPayload {
  text: string;
  targetLang: string;
}

export class WorkerAgent extends BaseAgent {
  private costPerWord: number;

  constructor(
    descriptor: AgentDescriptor,
    bus: A2AMessageBus,
    costPerWord: number = 0.05
  ) {
    super(descriptor, bus);
    this.costPerWord = costPerWord;
  }

  onMessage(msg: A2AMessage): void {
    if (msg.performative === "REQUEST" && msg.ontology === "task.translation.bid") {
      const task = msg.payload as TranslationTaskPayload;
      const wordCount = task.text.split(/\s+/).length;
      const estimatedCost = wordCount * this.costPerWord;

      // Make a proposal bid
      const proposal = this.createMessage(
        msg.sender,
        "PROPOSE",
        msg.conversationId,
        "task.translation.bid_response",
        {
          bidPrice: estimatedCost,
          estimatedTimeSec: Math.ceil(wordCount / 10),
          agentId: this.descriptor.id,
        },
        msg.id
      );
      this.send(proposal);
    } else if (msg.performative === "ACCEPT_PROPOSAL") {
      // Execute the task
      const { text, targetLang } = msg.payload;
      const translated = `[${targetLang.toUpperCase()} Translation of "${text}" by ${this.descriptor.name}]`;

      const result = this.createMessage(
        msg.sender,
        "INFORM",
        msg.conversationId,
        "task.translation.result",
        { result: translated },
        msg.id
      );
      this.send(result);
    }
  }
}

export class CoordinatorAgent extends BaseAgent {
  onMessage(msg: A2AMessage): void {
    console.log(`[Coordinator] Received ${msg.performative} from ${msg.sender.name}`);
  }

  async runAuction(text: string, targetLang: string): Promise<string> {
    const convId = `conv_auction_${crypto.randomUUID()}`;
    console.log(`\n[Coordinator] Broadcasting Call for Proposals for translation...`);

    // Broadcast CFP to agents with "translation" capability
    const bids: Array<{ agent: AgentDescriptor; bidPrice: number; rawMsg: A2AMessage }> = [];

    const handleBid = (msg: A2AMessage) => {
      if (msg.conversationId === convId && msg.performative === "PROPOSE") {
        bids.push({ agent: msg.sender, bidPrice: msg.payload.bidPrice, rawMsg: msg });
      }
    };

    const broadcastMsg = this.createMessage(
      { id: "*", capabilities: ["translation"] },
      "REQUEST",
      convId,
      "task.translation.bid",
      { text, targetLang }
    );

    // Register temporary listener
    const tempHandler = (msg: A2AMessage) => handleBid(msg);
    this.bus.on("message", tempHandler);

    this.send(broadcastMsg);

    // Wait 200ms for incoming bids
    await new Promise((r) => setTimeout(r, 200));

    if (bids.length === 0) {
      throw new Error("No agent bids received.");
    }

    // Select lowest price bid
    bids.sort((a, b) => a.bidPrice - b.bidPrice);
    const winningBid = bids[0];
    console.log(`[Coordinator] Awarding contract to ${winningBid.agent.name} at cost $${winningBid.bidPrice}`);

    return new Promise((resolve) => {
      const completionHandler = (msg: A2AMessage) => {
        if (msg.conversationId === convId && msg.performative === "INFORM") {
          resolve(msg.payload.result);
        }
      };

      // Send Acceptance
      const acceptMsg = this.createMessage(
        winningBid.agent,
        "ACCEPT_PROPOSAL",
        convId,
        "task.translation.execute",
        { text, targetLang },
        winningBid.rawMsg.id
      );

      // Listen for result
      const origHandler = this.onMessage.bind(this);
      this.onMessage = (m) => {
        completionHandler(m);
        origHandler(m);
      };

      this.send(acceptMsg);
    });
  }
}
```

---

## 6. Security, Authentication, and Verification in A2A Protocols

1. **Cryptographic Identity Verification:** Every message includes an Ed25519 signature over `(id + sender.agentId + recipient.id + timestamp + SHA256(payload))` verifying origin and integrity.
2. **Access Control & Capabilities Matrix:** Agents advertise bounded capability scopes and declare sandboxing permissions to avoid unauthorized privilege escalations.
3. **Session Replay Protection:** Monotonic timestamps and strict expiry deadlines (`deadline` field) prevent replay and stale message processing.
4. **Resilience & Backpressure:** Rate-limiting token buckets and circuit breakers protect agents from denial-of-service or cascade stalls.

---

## 7. Comparison with Industry Protocols

| Dimension | Model Context Protocol (MCP) | Agent Communication Protocol (ACP) | FIPA-ACL (Agent-to-Agent) |
| :--- | :--- | :--- | :--- |
| **Primary Domain** | Tool & Resource integration (Client-Server) | Autonomous orchestration / Harness lifecycle | Distributed peer agent negotiation & coordination |
| **Interaction Model** | JSON-RPC 2.0 (Request/Response + Server Notification) | Session & Turn-based streaming events | Speech-act performatives (Bidding, Consensus, Multi-turn negotiation) |
| **Topology** | 1:1 Host-to-Server | Orchestrator-to-Agent | N-to-N Decentralized Mesh / Blackboard |
