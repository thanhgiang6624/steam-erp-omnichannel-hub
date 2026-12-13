import { Module } from '@nestjs/common';
import { NotificationController } from './notification.controller';
import { TelegramBotService } from './telegram-bot.service';

@Module({
  controllers: [NotificationController],
  providers: [TelegramBotService],
  exports: [TelegramBotService],
})
export class TelegramBotModule {}
