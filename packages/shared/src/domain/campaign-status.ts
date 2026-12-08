/** Campaign lifecycle shown in the dashboard and enforced by the API. */
export const CAMPAIGN_STATUSES = ['SCHEDULED', 'RUNNING', 'COMPLETED', 'FAILED'] as const;

export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/**
 * Allowed campaign transitions. FAILED can go back to RUNNING because
 * `POST /campaigns/{id}/retry-failures` re-enqueues failed deliveries (FR-10).
 */
const CAMPAIGN_TRANSITIONS: Readonly<Record<CampaignStatus, readonly CampaignStatus[]>> = {
  SCHEDULED: ['RUNNING', 'FAILED'],
  RUNNING: ['COMPLETED', 'FAILED'],
  COMPLETED: [],
  FAILED: ['RUNNING'],
};

export function canTransitionCampaign(from: CampaignStatus, to: CampaignStatus): boolean {
  return CAMPAIGN_TRANSITIONS[from].includes(to);
}

export function isTerminalCampaignStatus(status: CampaignStatus): boolean {
  return CAMPAIGN_TRANSITIONS[status].length === 0;
}
