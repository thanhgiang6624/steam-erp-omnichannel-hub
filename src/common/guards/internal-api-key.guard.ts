import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';
import { Request } from 'express';

/**
 * Validates incoming service-to-service requests using X-Internal-Api-Key.
 */
@Injectable()
export class InternalApiKeyGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const headerValue = request.headers['x-internal-api-key'];
    const providedKey = Array.isArray(headerValue) ? headerValue[0] : headerValue;

    const validSecrets = [
      this.configService.get<string>('INTERNAL_SERVICE_SECRET'),
      this.configService.get<string>('ODOO_API_KEY'),
    ]
      .map((secret) => (secret || '').trim())
      .filter((secret) => secret.length > 0);

    if (validSecrets.length === 0) {
      throw new UnauthorizedException({
        code: 'ERR_SERVICE_SECRET_NOT_CONFIGURED',
        message: 'Internal service secret is not configured on the server.',
      });
    }

    if (!providedKey || !this.matchesAnySecret(providedKey.trim(), validSecrets)) {
      throw new UnauthorizedException({
        code: 'ERR_UNAUTHORIZED',
        message: 'Header X-Internal-Api-Key không hợp lệ hoặc bị thiếu.',
      });
    }

    return true;
  }

  private matchesAnySecret(providedKey: string, validSecrets: string[]): boolean {
    const providedBuffer = Buffer.from(providedKey, 'utf8');
    return validSecrets.some((secret) => {
      const expectedBuffer = Buffer.from(secret, 'utf8');
      if (providedBuffer.length !== expectedBuffer.length) {
        return false;
      }
      return timingSafeEqual(providedBuffer, expectedBuffer);
    });
  }
}
