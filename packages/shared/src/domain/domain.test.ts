import { describe, expect, it } from 'vitest';

import { CHANNELS, CHANNEL_LABELS, isChannel } from './channel.js';
import {
  CAMPAIGN_STATUSES,
  canTransitionCampaign,
  isTerminalCampaignStatus,
} from './campaign-status.js';
import {
  canTransitionNotification,
  isRetryableNotificationStatus,
  isTerminalNotificationStatus,
  NOTIFICATION_STATUSES,
} from './notification-status.js';

describe('channels', () => {
  it('lists the three delivery channels the platform supports', () => {
    expect(CHANNELS).toEqual(['EMAIL', 'SMS', 'PUSH']);
  });

  it('labels every channel for the interface', () => {
    for (const channel of CHANNELS) {
      expect(CHANNEL_LABELS[channel]).toBeTruthy();
    }
  });

  it('narrows unknown strings', () => {
    expect(isChannel('SMS')).toBe(true);
    expect(isChannel('sms')).toBe(false);
    expect(isChannel('FAX')).toBe(false);
  });
});

describe('campaign status', () => {
  it('covers every documented status', () => {
    expect(CAMPAIGN_STATUSES).toEqual(['SCHEDULED', 'RUNNING', 'COMPLETED', 'FAILED']);
  });

  it('runs a scheduled campaign and fails a running one', () => {
    expect(canTransitionCampaign('SCHEDULED', 'RUNNING')).toBe(true);
    expect(canTransitionCampaign('SCHEDULED', 'FAILED')).toBe(true);
    expect(canTransitionCampaign('RUNNING', 'COMPLETED')).toBe(true);
    expect(canTransitionCampaign('RUNNING', 'FAILED')).toBe(true);
  });

  it('lets a failed campaign resume when failures are re-enqueued', () => {
    expect(canTransitionCampaign('FAILED', 'RUNNING')).toBe(true);
  });

  it('lets a completed campaign resume when failures are re-enqueued', () => {
    expect(canTransitionCampaign('COMPLETED', 'RUNNING')).toBe(true);
    expect(canTransitionCampaign('COMPLETED', 'FAILED')).toBe(false);
    expect(isTerminalCampaignStatus('COMPLETED')).toBe(false);
  });

  it('refuses skipped states', () => {
    expect(canTransitionCampaign('SCHEDULED', 'COMPLETED')).toBe(false);
    expect(canTransitionCampaign('FAILED', 'COMPLETED')).toBe(false);
  });
});

describe('notification status', () => {
  it('covers every documented status', () => {
    expect(NOTIFICATION_STATUSES).toEqual([
      'PENDING',
      'PROCESSING',
      'SENT',
      'FAILED',
      'SKIPPED',
      'DELAYED',
      'DISCARDED',
    ]);
  });

  it('processes a pending notification', () => {
    expect(canTransitionNotification('PENDING', 'PROCESSING')).toBe(true);
    expect(canTransitionNotification('PROCESSING', 'SENT')).toBe(true);
    expect(canTransitionNotification('PROCESSING', 'FAILED')).toBe(true);
  });

  it('lets the rule engine resolve a notification before delivery', () => {
    expect(canTransitionNotification('PENDING', 'SKIPPED')).toBe(true);
    expect(canTransitionNotification('PENDING', 'DISCARDED')).toBe(true);
    expect(canTransitionNotification('PENDING', 'DELAYED')).toBe(true);
  });

  it('lets a rule refuse a message a worker has already claimed', () => {
    expect(canTransitionNotification('PROCESSING', 'SKIPPED')).toBe(true);
    expect(canTransitionNotification('PROCESSING', 'DISCARDED')).toBe(true);
  });

  it('resumes a delayed notification once quiet hours end', () => {
    expect(canTransitionNotification('DELAYED', 'PROCESSING')).toBe(true);
  });

  it('retries a failed notification but never a sent one', () => {
    expect(isRetryableNotificationStatus('FAILED')).toBe(true);
    expect(canTransitionNotification('FAILED', 'PROCESSING')).toBe(true);
    expect(canTransitionNotification('SENT', 'PROCESSING')).toBe(false);
    expect(isRetryableNotificationStatus('SENT')).toBe(false);
  });

  it('requeues a failed notification for a manual or planned retry', () => {
    expect(canTransitionNotification('FAILED', 'PENDING')).toBe(true);
  });

  it('treats sent, skipped and discarded as final', () => {
    expect(isTerminalNotificationStatus('SENT')).toBe(true);
    expect(isTerminalNotificationStatus('SKIPPED')).toBe(true);
    expect(isTerminalNotificationStatus('DISCARDED')).toBe(true);
    expect(isTerminalNotificationStatus('FAILED')).toBe(false);
    expect(isTerminalNotificationStatus('DELAYED')).toBe(false);
  });
});
