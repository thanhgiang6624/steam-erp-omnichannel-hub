export interface ApiErrorDetail {
  field?: string;
  detail: string;
}

export interface ApiEnvelope<T = unknown> {
  success: boolean;
  code: string;
  message: string;
  data?: T;
  errors?: ApiErrorDetail[];
  timestamp: string;
}

/**
 * Factory helper building standardized AGENTS.md Section 3 response envelopes.
 */
export class ApiResponse {
  static success<T>(
    data: T,
    code = 'SUCCESS',
    message = 'Thao tác thành công',
  ): ApiEnvelope<T> {
    return {
      success: true,
      code,
      message,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  static error(
    code: string,
    message: string,
    errors: ApiErrorDetail[] = [],
  ): ApiEnvelope<never> {
    return {
      success: false,
      code,
      message,
      errors,
      timestamp: new Date().toISOString(),
    };
  }
}
