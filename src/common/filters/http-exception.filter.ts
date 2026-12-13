import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ApiErrorDetail, ApiResponse } from '../dto/api-response.dto';

interface ExceptionPayload {
  code?: string;
  message?: string | string[];
  errors?: ApiErrorDetail[];
}

/**
 * Formats all HTTP, validation, and unhandled exceptions into AGENTS.md Section 3.2 Error Envelope.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'ERR_INTERNAL_SERVER';
    let message = 'Lỗi hệ thống nội bộ.';
    let errors: ApiErrorDetail[] = [];

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const rawResponse = exception.getResponse();
      const parsed = this.parseHttpExceptionResponse(status, rawResponse, exception.message);
      code = parsed.code;
      message = parsed.message;
      errors = parsed.errors;
    } else if (exception instanceof Error) {
      this.logger.error(
        `Unhandled error on ${request.method} ${request.url}: ${exception.message}`,
        exception.stack,
      );
      errors = [{ detail: exception.message }];
    } else {
      this.logger.error(`Unknown exception on ${request.method} ${request.url}`, String(exception));
    }

    response.status(status).json(ApiResponse.error(code, message, errors));
  }

  private parseHttpExceptionResponse(
    status: number,
    rawResponse: string | object,
    fallbackMessage: string,
  ): { code: string; message: string; errors: ApiErrorDetail[] } {
    if (typeof rawResponse === 'string') {
      return {
        code: this.defaultCodeForStatus(status),
        message: rawResponse,
        errors: [{ detail: rawResponse }],
      };
    }

    const payload = rawResponse as ExceptionPayload;
    const code = payload.code || this.defaultCodeForStatus(status);

    if (Array.isArray(payload.message)) {
      const errors: ApiErrorDetail[] = payload.message.map((item) => ({
        field: this.extractFieldFromValidationMessage(item),
        detail: item,
      }));
      return {
        code: payload.code || 'ERR_VALIDATION_FAILED',
        message: 'Dữ liệu đầu vào không hợp lệ.',
        errors,
      };
    }

    const message = payload.message || fallbackMessage || 'Yêu cầu thất bại.';
    const errors =
      Array.isArray(payload.errors) && payload.errors.length > 0
        ? payload.errors
        : [{ detail: message }];

    return { code, message, errors };
  }

  private extractFieldFromValidationMessage(msg: string): string | undefined {
    const match = msg.match(/^([a-zA-Z0-9_.]+)\s/);
    return match ? match[1] : undefined;
  }

  private defaultCodeForStatus(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return 'ERR_BAD_REQUEST';
      case HttpStatus.UNAUTHORIZED:
        return 'ERR_UNAUTHORIZED';
      case HttpStatus.FORBIDDEN:
        return 'ERR_FORBIDDEN';
      case HttpStatus.NOT_FOUND:
        return 'ERR_NOT_FOUND';
      case HttpStatus.CONFLICT:
        return 'ERR_CONFLICT';
      case HttpStatus.UNPROCESSABLE_ENTITY:
        return 'ERR_UNPROCESSABLE_ENTITY';
      case HttpStatus.BAD_GATEWAY:
        return 'ERR_BAD_GATEWAY';
      default:
        return 'ERR_INTERNAL_SERVER';
    }
  }
}
