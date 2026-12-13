import { Type } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsNumber,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class StudentInfoDto {
  @IsString()
  @IsNotEmpty()
  full_name!: string;

  @IsString()
  @IsNotEmpty()
  phone!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  parent_name!: string;

  @IsString()
  @IsNotEmpty()
  parent_phone!: string;
}

/**
 * Course enrollment payload matching API_SPEC.md Section 1.1 verbatim.
 */
export class CreateEnrollmentDto {
  @IsString()
  @IsNotEmpty()
  idempotency_key!: string;

  @IsString()
  @IsNotEmpty()
  source_channel!: string;

  @ValidateNested()
  @Type(() => StudentInfoDto)
  student!: StudentInfoDto;

  @IsString()
  @IsNotEmpty()
  course_code!: string;

  @IsString()
  @IsNotEmpty()
  classroom_code!: string;

  @IsNumber()
  @Min(0)
  tuition_fee!: number;

  @IsNumber()
  @Min(0)
  paid_amount!: number;

  @IsString()
  @IsNotEmpty()
  payment_method!: string;
}
