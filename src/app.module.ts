import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { CommonModule } from './common/common.module';
import { EnrollmentModule } from './enrollment/enrollment.module';
import { TelegramBotModule } from './telegram-bot/telegram-bot.module';
import { WebhookModule } from './webhook/webhook.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const password = configService.get<string>('REDIS_PASSWORD');
        return {
          connection: {
            host: configService.get<string>('REDIS_HOST', 'localhost'),
            port: Number(configService.get<string | number>('REDIS_PORT', 6379)),
            password:
              password && password.trim().length > 0 ? password : undefined,
          },
        };
      },
    }),
    CommonModule,
    EnrollmentModule,
    WebhookModule,
    TelegramBotModule,
  ],
})
export class AppModule {}
