// Ordered reasoning levels supported by the Codex/Responses contract.
const levels=['none','minimal','low','medium','high','xhigh','max','ultra'];
export function highestReasoningEffort(model) {
  const supported=new Set([...(model?.capabilities?.reasoningEfforts||[]),...(model?.verification?.verifiedEfforts||[])]);
  return [...levels].reverse().find(level=>supported.has(level))||null;
}
