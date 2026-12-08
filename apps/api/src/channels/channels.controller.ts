import { CHANNEL_LABELS, CHANNELS, type Channel } from '@appfuxion/shared';
import { Controller, Get } from '@nestjs/common';

export interface ChannelResponse {
  id: Channel;
  label: string;
}

export interface ChannelsResponse {
  channels: ChannelResponse[];
}

@Controller('channels')
export class ChannelsController {
  @Get()
  list(): ChannelsResponse {
    return {
      channels: CHANNELS.map((channel) => ({ id: channel, label: CHANNEL_LABELS[channel] })),
    };
  }
}
