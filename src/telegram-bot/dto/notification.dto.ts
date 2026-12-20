import {
  IsArray,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
} from 'class-validator';

/**
 * Payload for asset preventive maintenance alerts (API_SPEC 1.4) and AP discrepancy alerts.
 */
export class AssetMaintenanceAlertDto {
  @IsString()
  @IsNotEmpty()
  alert_id!: string;

  @IsString()
  @IsOptional()
  asset_code?: string;

  @IsString()
  @IsOptional()
  asset_name?: string;

  @IsString()
  @IsOptional()
  branch_name?: string;

  @IsString()
  @IsOptional()
  maintenance_type?: string;

  @IsString()
  @IsOptional()
  due_date?: string;

  @IsNumber()
  @IsOptional()
  usage_hours?: number;

  // Optional AP 3-Way Matching discrepancy fields (sent by Project 3B / Odoo)
  @IsString()
  @IsOptional()
  reconciliation_id?: string;

  @IsString()
  @IsOptional()
  po_number?: string;

  @IsString()
  @IsOptional()
  supplier_invoice_number?: string;

  @IsString()
  @IsOptional()
  vendor_name?: string;

  @IsString()
  @IsOptional()
  severity?: string;

  @IsString()
  @IsOptional()
  summary?: string;

  @IsString()
  @IsOptional()
  message?: string;

  @IsArray()
  @IsOptional()
  discrepancies?: Array<Record<string, unknown>>;
}

/**
 * Dedicated DTO for AP 3-Way Matching discrepancy alerts from Project 3B (Java).
 */
export class ApDiscrepancyAlertDto {
  @IsString()
  @IsOptional()
  alert_id?: string;

  @IsString()
  @IsNotEmpty()
  reconciliation_id!: string;

  @IsString()
  @IsNotEmpty()
  po_number!: string;

  @IsString()
  @IsNotEmpty()
  supplier_invoice_number!: string;

  @IsString()
  @IsOptional()
  vendor_name?: string;

  @IsString()
  @IsOptional()
  severity?: string;

  @IsString()
  @IsOptional()
  summary?: string;

  @IsString()
  @IsOptional()
  message?: string;

  @IsArray()
  @IsOptional()
  discrepancies?: Array<Record<string, unknown>>;
}

/**
 * Request payload for simulating Telegram inline button approval in MOCK_MODE or testing.
 */
export class SimulateApprovalDto {
  @IsString()
  @IsNotEmpty()
  approval_request_id!: string;

  @IsString()
  @IsOptional()
  approval_type?: string;

  @IsString()
  @IsNotEmpty()
  reference_code!: string;

  @IsString()
  @IsIn(['APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'REJECTED';

  @IsString()
  @IsOptional()
  approver_telegram_id?: string;

  @IsString()
  @IsOptional()
  approver_name?: string;

  @IsString()
  @IsOptional()
  note?: string;
}

/**
 * Request payload for simulating instructor /checkin command in MOCK_MODE or testing.
 */
export class SimulateCheckinDto {
  @IsString()
  @IsNotEmpty()
  instructor_code!: string;

  @IsString()
  @IsNotEmpty()
  classroom_code!: string;

  @IsString()
  @IsNotEmpty()
  session_code!: string;

  @IsString()
  @IsOptional()
  checkin_time?: string;

  @IsString()
  @IsOptional()
  telegram_user_id?: string;
}
