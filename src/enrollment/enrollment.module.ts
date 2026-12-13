import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TelegramBotModule } from '../telegram-bot/telegram-bot.module';
import { EnrollmentController } from './enrollment.controller';
import { EnrollmentProcessor } from './enrollment.processor';

@Module({
  imports: [
    BullModule.registerQueue({ name: 'enrollment_queue' }),
    TelegramBotModule,
  ],
  controllers: [EnrollmentController],
  providers: [EnrollmentProcessor],
})
export class EnrollmentModule {}
