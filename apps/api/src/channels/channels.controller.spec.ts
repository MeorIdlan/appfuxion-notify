import { ChannelsController } from './channels.controller.js';

describe('ChannelsController', () => {
  it('returns every supported channel with its label', () => {
    const { channels } = new ChannelsController().list();

    expect(channels).toEqual([
      { id: 'EMAIL', label: 'Email' },
      { id: 'SMS', label: 'SMS' },
      { id: 'PUSH', label: 'Push' },
    ]);
  });
});
