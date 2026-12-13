import { HttpModule } from '@nestjs/axios';
import { Global, Module } from '@nestjs/common';
import { InternalApiKeyGuard } from './guards/internal-api-key.guard';
import { HealthController } from './health.controller';
import { OdooClientService } from './odoo/odoo-client.service';
import { RedisService } from './redis/redis.service';

@Global()
@Module({
  imports: [HttpModule],
  controllers: [HealthController],
  providers: [RedisService, OdooClientService, InternalApiKeyGuard],
  exports: [RedisService, OdooClientService, InternalApiKeyGuard, HttpModule],
})
export class CommonModule {}
