// Renders the chat's paid approval cards with no agent or provider: a Tripo task with
// enough credits and one without. Open /tests/approval-harness.html in a plain browser
// on CatKit's dev server (it replaces window.catkit, which Electron keeps read-only).
// ?balance=<credits> sets the Tripo balance.
import { createRoot } from "react-dom/client";
import { ChatApprovalCard } from "../src/renderer/chat-approval-card.tsx";
import type { Pack } from "../src/shared/pack.ts";
import "../src/renderer/index.css";
import "../src/renderer/components/ui/controls.css";
import "../src/renderer/chat-panel.css";

const balance = Number(new URLSearchParams(location.search).get("balance") ?? 1200);
Object.assign(window, {
  catkit: {
    async tripoBalance() {
      return { balance, frozen: 0 };
    },
    async readAsset() {
      return "";
    },
  },
});

const pack = {
  id: "approval-harness",
  name: "Approval harness",
  references: [],
  models: [],
  scenes: [],
  captures: [],
} as unknown as Pack;
const options = [
  { id: "approve", label: "Approve" },
  { id: "deny", label: "Not now" },
];
const request = (name: string, credits: string, why = "") => ({
  requestId: name,
  kind: "tool-approval",
  prompt: why,
  action: {
    toolName: "generate_3d_model",
    input: {
      source: "text",
      name,
      prompt: `A ${name.toLowerCase()} for the workshop`,
      textureQuality: credits,
    },
  },
  options,
});

function Fixture() {
  return (
    <div className="chat-panel" style={{ width: 380, margin: "0 auto", padding: 12 }}>
      <ChatApprovalCard
        request={request("Enchanting Anvil", "standard")}
        pack={pack}
        imageModel="openai/gpt-image-2.5-sunburst"
        respond={() => {}}
      />
      <ChatApprovalCard
        request={request("Rune Totem", "detailed")}
        pack={pack}
        imageModel="openai/gpt-image-2.5-sunburst"
        respond={() => {}}
      />
      <ChatApprovalCard
        request={request(
          "Moss Golem",
          "standard",
          "What generate_reference_image cost today (spend-1a2b3c) was never recorded, so what is left of the day's money isn't known. The person can look it up at the provider and run `catkit approvals settle spend-1a2b3c USD`, with 0 if it wasn't charged; until then CatKit asks each time.",
        )}
        pack={pack}
        imageModel="openai/gpt-image-2.5-sunburst"
        respond={() => {}}
      />
    </div>
  );
}
createRoot(document.getElementById("test-root")!).render(<Fixture />);
