import { Controller, Get } from '@nestjs/common';
import { ApiEnvelope, ApiResponse } from './dto/api-response.dto';
import { RedisService } from './redis/redis.service';

export interface HealthData {
  service: string;
  status: 'UP' | 'DEGRADED';
  redis: 'CONNECTED' | 'DISCONNECTED';
}

/**
 * Health check endpoint used by Docker Compose and upstream services.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly redisService: RedisService) {}

  @Get()
  async getHealth(): Promise<ApiEnvelope<HealthData>> {
    let redisConnected = false;
    try {
      const pong = await this.redisService.ping();
      redisConnected = pong === 'PONG';
    } catch {
      redisConnected = false;
    }

    const status = redisConnected ? 'UP' : 'DEGRADED';
    return ApiResponse.success(
      {
        service: 'omnichannel-hub',
        status,
        redis: redisConnected ? 'CONNECTED' : 'DISCONNECTED',
      },
      redisConnected ? 'HEALTHY' : 'DEGRADED',
      redisConnected
        ? 'Omnichannel Hub đang hoạt động bình thường.'
        : 'Omnichannel Hub hoạt động nhưng mất kết nối Redis.',
    );
  }
}
