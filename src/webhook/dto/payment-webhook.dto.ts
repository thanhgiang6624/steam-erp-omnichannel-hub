import {
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

/**
 * Payment webhook payload matching API_SPEC.md Section 1.2 verbatim.
 */
export class PaymentWebhookDto {
  @IsString()
  @IsNotEmpty()
  idempotency_key!: string;

  @IsString()
  @IsOptional()
  gateway?: string;

  @IsString()
  @IsNotEmpty()
  transaction_ref!: string;

  @IsString()
  @IsNotEmpty()
  order_name!: string;

  @IsNumber()
  @Min(1)
  amount!: number;

  @IsISO8601()
  @IsNotEmpty()
  paid_at!: string;
}
