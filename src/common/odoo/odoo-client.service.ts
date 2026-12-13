import { HttpService } from '@nestjs/axios';
import {
  BadGatewayException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import { ApiEnvelope } from '../dto/api-response.dto';

export interface OdooStudentPayload {
  full_name: string;
  phone: string;
  email: string;
  parent_name: string;
  parent_phone: string;
}

export interface OdooEnrollmentPayload {
  idempotency_key: string;
  source_channel: string;
  student: OdooStudentPayload;
  course_code: string;
  classroom_code: string;
  tuition_fee: number;
  paid_amount: number;
  payment_method: string;
}

export interface OdooEnrollmentResponseData {
  order_id: number;
  order_name: string;
  student_code: string;
  current_debt?: number;
  requested_debt?: number;
  credit_limit?: number;
  status: string;
  reserved_asset_codes?: string[];
  approval_request_id?: string;
}

export interface OdooPaymentWebhookPayload {
  idempotency_key: string;
  gateway: string;
  transaction_ref: string;
  order_name: string;
  amount: number;
  paid_at: string;
}

export interface OdooPaymentResponseData {
  order_name: string;
  payment_id: number;
  remaining_debt: number;
  order_status: string;
  einvoice_triggered: boolean;
}

export interface OdooApprovalDecisionPayload {
  approval_request_id: string;
  approval_type: string;
  reference_code: string;
  decision: 'APPROVED' | 'REJECTED';
  approver_telegram_id: string;
  approver_name: string;
  note?: string;
}

export interface OdooApprovalDecisionData {
  approval_request_id: string;
  reference_code: string;
  new_document_status: string;
}

export interface OdooInstructorCheckinPayload {
  instructor_code: string;
  classroom_code: string;
  session_code: string;
  checkin_time: string;
  telegram_user_id: string;
}

export interface OdooInstructorCheckinData {
  session_code: string;
  instructor_name: string;
  assigned_assets: string[];
  attendance_status: string;
}

/**
 * HTTP client communicating with Project 1 (Odoo Core) REST APIs per API_SPEC.md 1.1-1.4.
 */
@Injectable()
export class OdooClientService {
  private readonly logger = new Logger(OdooClientService.name);
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {
    this.baseUrl = this.configService
      .get<string>('ODOO_BASE_URL', 'http://odoo-core:8069')
      .replace(/\/+$/, '');
    this.apiKey = (
      this.configService.get<string>('INTERNAL_SERVICE_SECRET') ||
      this.configService.get<string>('ODOO_API_KEY') ||
      ''
    ).trim();
  }

  /**
   * API_SPEC 1.1: POST /api/v1/erp/oms/enrollments
   */
  async createEnrollment(
    payload: OdooEnrollmentPayload,
    idempotencyKey: string,
  ): Promise<{ status: number; body: ApiEnvelope<OdooEnrollmentResponseData> }> {
    return this.postToOdoo<OdooEnrollmentResponseData>(
      '/api/v1/erp/oms/enrollments',
      payload,
      idempotencyKey,
    );
  }

  /**
   * API_SPEC 1.2: POST /api/v1/erp/oms/payments/webhook
   */
  async forwardPaymentWebhook(
    payload: OdooPaymentWebhookPayload,
    idempotencyKey: string,
  ): Promise<{ status: number; body: ApiEnvelope<OdooPaymentResponseData> }> {
    return this.postToOdoo<OdooPaymentResponseData>(
      '/api/v1/erp/oms/payments/webhook',
      payload,
      idempotencyKey,
    );
  }

  /**
   * API_SPEC 1.3: POST /api/v1/erp/bpm/approvals/decision
   */
  async submitApprovalDecision(
    payload: OdooApprovalDecisionPayload,
  ): Promise<{ status: number; body: ApiEnvelope<OdooApprovalDecisionData> }> {
    return this.postToOdoo<OdooApprovalDecisionData>(
      '/api/v1/erp/bpm/approvals/decision',
      payload,
    );
  }

  /**
   * API_SPEC 1.4: POST /api/v1/erp/hrm/instructor-checkin
   */
  async submitInstructorCheckin(
    payload: OdooInstructorCheckinPayload,
  ): Promise<{ status: number; body: ApiEnvelope<OdooInstructorCheckinData> }> {
    return this.postToOdoo<OdooInstructorCheckinData>(
      '/api/v1/erp/hrm/instructor-checkin',
      payload,
    );
  }

  private async postToOdoo<T>(
    path: string,
    payload: unknown,
    idempotencyKey?: string,
  ): Promise<{ status: number; body: ApiEnvelope<T> }> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Internal-Api-Key': this.apiKey,
    };

    if (idempotencyKey) {
      headers['X-Idempotency-Key'] = idempotencyKey;
    }

    try {
      const response = await firstValueFrom(
        this.httpService.post<ApiEnvelope<T>>(url, payload, {
          headers,
          timeout: 15000,
        }),
      );
      return {
        status: response.status,
        body: response.data,
      };
    } catch (error) {
      throw this.mapAxiosError(error, path);
    }
  }

  private mapAxiosError(error: unknown, path: string): HttpException {
    if (error instanceof AxiosError) {
      if (error.response) {
        const status = error.response.status;
        const data = error.response.data as Partial<ApiEnvelope> | undefined;
        this.logger.warn(
          `Odoo returned HTTP ${status} on ${path}: ${JSON.stringify(data)}`,
        );
        return new HttpException(
          {
            code: data?.code || 'ERR_ODOO_REQUEST_FAILED',
            message:
              data?.message || `Odoo từ chối yêu cầu tại ${path} (HTTP ${status}).`,
            errors: data?.errors || [{ detail: `Upstream status ${status}` }],
          },
          status,
        );
      }

      this.logger.error(`Network error calling Odoo ${path}: ${error.message}`);
      return new BadGatewayException({
        code: 'ERR_ODOO_UNAVAILABLE',
        message: `Không thể kết nối tới Odoo Core (${this.baseUrl}).`,
        errors: [{ detail: error.message }],
      });
    }

    const detail = error instanceof Error ? error.message : String(error);
    this.logger.error(`Unexpected error calling Odoo ${path}: ${detail}`);
    return new BadGatewayException({
      code: 'ERR_ODOO_UNAVAILABLE',
      message: 'Lỗi không xác định khi giao tiếp với Odoo Core.',
      errors: [{ detail }],
    });
  }
}
