// Hard kill switch for automated outreach (drafting, sending, follow-ups).
//
// Automation is OFF unless OUTREACH_AUTOMATION_ENABLED="true" is set in the
// deployment env. This sits above the Settings toggles on purpose: the
// cycle must not restart on its own when Anthropic/Gmail/Apollo credits are
// replenished or someone flips a toggle in the UI. Manual "send" buttons in
// the dashboard are unaffected.
export function outreachAutomationEnabled(): boolean {
  return process.env.OUTREACH_AUTOMATION_ENABLED === "true";
}
