/**
 * A campaign the tenant's package cannot pay for (FR-28). It is its own error because the
 * API must answer "payment required", not "bad request": nothing about the upload is wrong.
 */
export class CampaignQuotaExceeded extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'CampaignQuotaExceeded';
  }
}
