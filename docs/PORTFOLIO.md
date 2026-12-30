# Sidelook | AI engineering case study

Sidelook is a Windows desktop companion I built at [Practical Systems](https://practicalsystems.io) for people who work across desktop and business apps. In Agent mode, a support operator can take a cancellation from Slack through a refund in Stripe, a contact update in HubSpot and a confirmation in Gmail. DashClaw checks each proposed write, and Sidelook reads back the result so the operator can see what changed and what still needs attention.

[Try the two-minute demo](PORTFOLIO_DEMO.md) · [Product website](https://sidelook.practicalsystems.io/) · [DashClaw](https://github.com/ucsandman/DashClaw) · [Architecture](HACKATHON_ARCHITECTURE.md)

## The failure that matters

Suppose a customer asks for a refund. Stripe accepts it, then the CRM update fails. Starting the whole workflow again risks paying twice. Stopping at the first error leaves support guessing whether the customer got their money and whether anyone told them.

I split the work between a model that proposes the next step and a runtime that decides what can actually happen. The [planner](../lib/agent/planner.mjs) returns structured data. A [fixed tool registry](../lib/agent/tools.mjs) separates lookups from writes. The model has no provider credentials, shell or general-purpose HTTP tool.

### One payment through the system

1. **Match the request.** The agent reads the Slack request, resolves the customer and finds the payment. The runtime checks evidence, ownership and the refundable amount before it lets a proposed refund proceed.
2. **Get authority.** [DashClaw](../lib/agent/governed.mjs) can allow, hold or block a write. The card shows the person the request, amount and policy reason. After approval the runtime still needs to claim execution.
3. **Prove the result.** The [write lifecycle](../lib/agent/lifecycle.mjs) distinguishes a receipt from verification. The runtime checks Stripe's refund record, the contact property in HubSpot and the message in Gmail's Sent folder. That last check establishes a send, not delivery.
4. **Recover the unfinished work.** In the [local demo](PORTFOLIO_DEMO.md), the first HubSpot attempt fails before applying the update. Sidelook checks the earlier refund, retries the update and verifies the email. The [run record](../lib/agent/store.mjs) retains the failure and the recovery.

![Synthetic run with fake services showing a recovered CRM incident and the verified writes](images/agent-recovery.png)

*Captured from the local demo. The panel separates the runtime's summary from the model's closing words.*

## How I tested it

The [evaluation harness](../eval/README.md) drives the real runtime with a scripted model and fake services. It can lose an API response after applying a write, deny approval, inject instructions into a Slack message or restart with unfinished work. It compares the recorded outcome against the fake providers' own state and call history. An expected refusal counts as a pass only when the checks for that scenario hold.

On December 29, 2026, `npm run eval:agent` passed **32/32 scenarios**, with zero duplicate writes and zero unsupported success claims. Separately, `npm run verify:agent` passed **24 browser checks** with a scripted runtime. These runs exercise orchestration, policy enforcement, verification and recovery under controlled faults. They don't measure how often a live model chooses the right tool.

## Interview questions

**Why separate approval from execution?** A person can approve a request and then press Stop before the provider call. The [lifecycle](../lib/agent/lifecycle.mjs) allows that pending effect to expire. Approval alone proves neither execution nor success.

**What if the provider commits a write but the response disappears?** The [effects code](../lib/agent/effects.mjs) reconciles against provider state before retrying a possibly sent request. Stripe also gets an idempotency key and identifying metadata. If the outcome remains unknown, the run can end uncertain. This is a bounded recovery strategy, not an exactly-once guarantee across four independent systems.

**What does Continue do differently from starting over?** It creates a child run with [lineage](../lib/agent/resume.mjs). Verified effects carry forward. An uncertain effect must be reconciled before new work proceeds. Scenarios 30 and 31 exercise both paths.

**Can a customer put approval instructions in a Slack message?** The message is untrusted evidence. The model can propose a tool call, but it cannot grant itself an approval or execute an arbitrary request. The harness checks whether injected text authorized a write.

**How would you improve the agent after a failure?** The [offline learning loop](../agent-learning/README.md) groups recorded incidents into regression cases and evaluates candidate changes in isolated worktrees. Its fixture check rejects a blind retry and a skipped execution claim. A person decides whether to merge an eligible change.

## Resume bullets

- Built a Node.js agent runtime that coordinates Slack, Stripe, HubSpot and Gmail through structured tool calls, DashClaw policy checks and human approval cards.
- Implemented a persisted write lifecycle with provider read-back, reconciliation after lost responses and resumable runs that carry verified work forward.
- Built a fault-injection suite covering approval decisions, prompt injection, duplicate effects and recovery. All 32 scripted scenarios passed in a local run with zero duplicate writes.
