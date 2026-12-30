# One refund, one approval, one failed CRM update

**If Stripe already returned the money, what happens when HubSpot fails?** Run [scenario 13](../eval/scenarios.mjs) in the Sidelook panel and make the approval decision yourself.

## Run it locally

1. Open a terminal in the source checkout with Node.js 24 or newer. Run `npm ci` once.
2. Run `npm run demo:agent`. Open the loopback address it prints in Chrome or Edge. The port changes each time.
3. Press **Start** on the fixed Acme goal. Scroll through the timeline and the **DashClaw policy approval** card. Look for Dana's request, payment `pi_acme1` and **$485.00**.
4. Press **Approve**. After **Completed**, scroll back to the first Stripe receipt. Read down to **Run summary**, then open **Diagnostics**.
5. Press **Ctrl+C** in the terminal when finished. Restart the command for a fresh payment. Try **Reject** or **Stop** while the approval is pending to see a run with zero writes executed.

The [launcher](../scripts/portfolio-demo.mjs) uses the real Agent runtime, DashClaw SDK, run store and [panel](../public/agent.js). It supplies a scripted model, an in-process fake DashClaw server and in-memory Slack, Stripe, HubSpot and Gmail. After installation, it needs no accounts, model download or network beyond loopback. Each launch stores its synthetic run under `.artifacts/portfolio-*/`. Reloading the page reopens that run.

Use the panel's **Stop** button here. The global **Ctrl+Shift+F12** shortcut belongs to the installed Windows app. The [hackathon demo](HACKATHON_DEMO.md) is a separate walkthrough for configured accounts.

## Two-minute shot list and narration

Keep the browser about 620 pixels wide. Record the panel only. Leave the synthetic data label visible. The timestamps are editing cues. The rows arrive quickly after approval, so use the completed timeline for close-ups.

| Time | Shot | What to say |
| --- | --- | --- |
| 0:00–0:15 | Frame the goal and press **Start**. | “Dana asked us to refund the last payment and email confirmation. We also need to update the CRM. I'm running Sidelook locally with a scripted model and fake services.” |
| 0:15–0:35 | Scroll up to the Slack and Stripe reads. Open **Details** beside the payment result. | “Sidelook finds the cancellation request in Slack, matches Acme in Stripe and looks up the payment. I can check which transaction the agent picked.” |
| 0:35–0:55 | Hold on the card. Point to the Slack quote, amount and policy reason. Press **Approve**. | “DashClaw held this refund for a person. Here's Dana's request alongside the $485 payment. Nothing has moved yet. I'm approving this specific refund.” |
| 0:55–1:15 | Scroll to **DashClaw released**. Show the **accepted** and **verified** rows in order. | “The runtime claims permission to execute the write. Stripe returns a receipt. Sidelook reads the refund back before counting it as verified.” |
| 1:15–1:40 | Follow **HubSpot update failed**, **Checking previous effects**, **Retrying HubSpot safely** and **Recovered**. | “I injected a failure before HubSpot applied the change. Sidelook checks the earlier refund, retries the CRM step and reads back the unqualified status. It never issues a second refund.” |
| 1:40–2:00 | Show **Gmail send verified**, then **Run summary** and **Diagnostics**. | “Gmail has the confirmation in Sent. Three writes verified, one approval, zero duplicate side effects and nothing unresolved. Diagnostics still shows the fault and how the run recovered.” |

## What to look for

| Held for a person | Completed after recovery |
| --- | --- |
| ![Synthetic approval showing the Slack quote, payment and decision buttons](images/agent-approval.png) | ![Synthetic timeline showing the recovered CRM update, Gmail verification, summary and diagnostics](images/agent-recovery.png) |

Both screenshots come from the same local fake-provider run. The summary counted five apps including DashClaw, eight tool calls and one recovered incident. IDs and decision deadlines change on each run. Gmail verification checks the sender's Sent mailbox. It cannot establish delivery to the recipient.

For the automated version, run `node eval/run.mjs --only 13`. That driver approves the refund itself and checks the outcome, including the number of refunds in fake Stripe. [See all scenarios](../eval/README.md).
